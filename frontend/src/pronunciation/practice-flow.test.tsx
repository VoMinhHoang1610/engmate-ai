import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiFetch } from '../api/database';
import { Shadowing } from './Shadowing';
import { request } from './practice';
vi.mock('../api/database', () => ({ apiFetch: vi.fn() }));
const mic = vi.hoisted(() => ({ start: vi.fn(), cancel: vi.fn(), finish: vi.fn() }));
vi.mock('./capture', () => ({ useCapture: () => mic }));
const tip = '<img src=x onerror=alert(1)>';
const catalog = {
  catalog: {
    sets: [
      {
        id: 'test',
        level: 'A1',
        sentences: [
          {
            id: 'ref',
            sentence: 'Come here.',
            translation_vi: 'Đến đây.',
            chunks: [{ id: 'c', text: 'Come here.' }],
          },
        ],
      },
    ],
    words: [],
  },
  ipa_tips: { tips: [] },
};
let end: () => void;
const pause = vi.fn();
beforeEach(() => {
  vi.stubGlobal(
    'Audio',
    class {
      onended: () => void = () => {};
      pause = pause;
      play() {
        end = () => this.onended?.();
        return Promise.resolve();
      }
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = vi.fn(() => 'blob:mock');
      static revokeObjectURL = vi.fn();
    },
  );
  vi.mocked(apiFetch).mockImplementation(async (path) =>
    path.includes('/tts') ? new Response('audio') : Response.json(catalog),
  );
});
afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('requires consent, waits for playback and reuses the session sample', async () => {
  const view = render(<Shadowing />);
  const listen = await screen.findByRole('button', { name: 'Nghe cụm mẫu' });
  expect(apiFetch).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'Bắt đầu thu' })).toBeNull();
  fireEvent.click(listen);
  await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledOnce());
  act(() => end());
  expect(mic.start).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Đồng ý luyện tập' }));
  fireEvent.click(screen.getByLabelText('Tự thu khi nghe mẫu xong'));
  fireEvent.click(listen);
  expect(mic.start).not.toHaveBeenCalled();
  act(() => end());
  expect(mic.start).toHaveBeenCalledOnce();
  expect(apiFetch).toHaveBeenCalledTimes(2);
  view.unmount();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock');
  expect(mic.cancel).toHaveBeenCalled();
});

it('sends binary WAV once per attempt, retains a prior score on retake and escapes feedback', async () => {
  let attempts = 0;
  vi.mocked(apiFetch).mockImplementation(async (path, options) => {
    if (path.endsWith('/catalog')) return Response.json(catalog);
    if (path.endsWith('/attempts')) {
      attempts++;
      return Response.json({ attempt_id: 'mock' });
    }
    expect(options?.body).toBeInstanceOf(Blob);
    return Response.json(
      attempts === 1
        ? { status: 'scored', chunk_score: 70, feedback: [tip], words: [] }
        : { status: 'retake' },
    );
  });
  const view = render(<Shadowing />);
  fireEvent.click(await screen.findByRole('button', { name: 'Đồng ý luyện tập' }));
  for (let i = 0; i < 2; i++) {
    fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu thu' }));
    act(() => mic.start.mock.lastCall?.[2](new Blob(['fake'], { type: 'audio/wav' })));
    if (i === 0) {
      expect(await screen.findByText(tip)).toBeInTheDocument();
      expect(view.container.querySelector('img')).toBeNull();
    } else expect(await screen.findByText(/Cần thu lại do tín hiệu/)).toBeInTheDocument();
  }
  expect(screen.getByText('Gợi ý luyện tập · 70/100')).toBeInTheDocument();
  expect(screen.getByText('Điểm luyện câu · tính từ các cụm')).toBeInTheDocument();
  view.rerender(<Shadowing key="other" />);
  expect(await screen.findByRole('button', { name: 'Đồng ý luyện tập' })).toBeInTheDocument();
  expect(screen.queryByText('Điểm luyện câu · tính từ các cụm')).toBeNull();
});

it('cancels active work when the tab becomes hidden', async () => {
  const view = render(<Shadowing />);
  fireEvent.click(await screen.findByRole('button', { name: 'Đồng ý luyện tập' }));
  fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu thu' }));
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  act(() => document.dispatchEvent(new Event('visibilitychange')));
  expect(screen.getByRole('button', { name: 'Bắt đầu thu' })).toBeEnabled();
  view.unmount();
  expect(mic.cancel).toHaveBeenCalled();
});

it.each(
  'catalog_unavailable scoring_unavailable invalid_recording invalid_reference recording_too_large scoring_input_rejected scoring_credentials scoring_permission provider_busy provider_failure scoring_timeout scoring_network invalid_provider_result unknown_provider_state daily_attempts daily_seconds service_budget credit_limit_exhausted minute_limit attempt_busy attempt_conflict attempt_expired registry_full'.split(
    ' ',
  ),
)('renders the application message and action for %s', async (code) => {
  vi.mocked(apiFetch).mockResolvedValue(
    Response.json(
      { detail: { code, message: 'Thông báo từ EngMate.' } },
      { status: 429, headers: code === 'daily_seconds' ? { 'Retry-After': '60' } : {} },
    ),
  );
  await expect(request('/attempts', new AbortController().signal)).rejects.toThrow(
    code === 'daily_seconds'
      ? /Có thể thử lại lúc/
      : code === 'attempt_conflict' || code === 'attempt_expired'
        ? /bắt đầu lượt thu mới/
        : /Thông báo từ EngMate.*thử lại/,
  );
});
