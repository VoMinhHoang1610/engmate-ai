import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiFetch } from '../api/database';
import { docVanBan } from '../speech/audio';
import { ToeicTeacherRoom } from './ToeicTeacherRoom';

vi.mock('../api/database', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/database')>()),
  apiFetch: vi.fn(),
}));
vi.mock('../speech/audio', () => ({ docVanBan: vi.fn(), dungDoc: vi.fn() }));

const reply = '[SAY]Hello, Linh![/SAY][NOTE]✗ I is happy.\n✓ I am happy.[/NOTE]';

function answer(message: string | null, response = reply) {
  vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ message, reply: response }));
}

function requestBody(index = 0) {
  const [path, request] = vi.mocked(apiFetch).mock.calls[index];
  expect(path).toBe('/api/toeic/turn');
  expect(request?.method).toBe('POST');
  return JSON.parse(String(request?.body));
}

async function startLesson() {
  answer(null);
  render(<ToeicTeacherRoom onBack={vi.fn()} />);
  fireEvent.click(screen.getByRole('radio', { name: 'Từ vựng' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Tên học viên' }), {
    target: { value: '  Linh  ' },
  });
  fireEvent.click(screen.getByRole('radio', { name: 'Trung cấp' }));
  fireEvent.change(screen.getByRole('slider', { name: 'Điểm mục tiêu' }), {
    target: { value: '750' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu buổi học' }));
  await screen.findByText('Hello, Linh!');
}

describe('ToeicTeacherRoom', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(docVanBan).mockResolvedValue(undefined);
    // The real api() closes over apiFetch, so intercept its underlying fetch.
    vi.stubGlobal('fetch', apiFetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('opens the selected mode with the hidden greeting request', async () => {
    await startLesson();
    expect(requestBody()).toEqual({
      settings: {
        student_name: 'Linh',
        level: 'Intermediate',
        mode: 'Vocabulary',
        target_score: 750,
        explain_in_vietnamese: true,
      },
      message: null,
      history: [],
    });
  });

  it('shows SAY in the conversation and NOTE in the notes panel only', async () => {
    await startLesson();
    const log = within(screen.getByRole('log', { name: 'Hội thoại' }));
    const summary = screen.getByText('Bảng ghi chú');
    const notes = within(summary.closest('details')!);
    expect(log.getByText('Hello, Linh!')).toBeVisible();
    expect(log.queryByText('✗ I is happy.')).not.toBeInTheDocument();
    expect(notes.getByText('✗ I is happy.')).toHaveClass('learning-error');
    expect(notes.getByText('✓ I am happy.')).toBeVisible();
    expect(docVanBan).toHaveBeenCalledWith(
      'Hello, Linh!',
      1,
      expect.anything(),
      expect.any(Function),
    );
  });

  it('sends a quick reply with history and keeps earlier notes', async () => {
    await startLesson();
    const prompt = 'Give me another example.';
    answer(prompt, '[SAY]Here is another example.[/SAY][NOTE]A new note.[/NOTE]');
    fireEvent.click(screen.getByRole('button', { name: prompt }));
    expect(await screen.findByText('Here is another example.')).toBeVisible();
    expect(requestBody(1)).toMatchObject({ message: prompt, history: [{ message: null, reply }] });
    const previous = screen.getByText('Ghi chú trước (1)').closest('details') as HTMLDetailsElement;
    expect(previous.open).toBe(false);
    fireEvent.click(within(previous).getByText('Ghi chú trước (1)'));
    expect(within(previous).getByText('✓ I am happy.')).toBeVisible();
    expect(screen.getByText('A new note.')).toBeVisible();
  });

  it('keeps the current session when a mode change is canceled', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await startLesson();
    const mode = screen.getByRole('combobox', { name: 'Chế độ học' });
    fireEvent.change(mode, { target: { value: 'Grammar' } });
    expect(confirm).toHaveBeenCalledWith('Đổi chế độ sẽ bắt đầu buổi mới. Tiếp tục?');
    expect(mode).toHaveValue('Vocabulary');
    expect(screen.getByText('Hello, Linh!')).toBeVisible();
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it('starts a fresh greeting after a confirmed mode change', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await startLesson();
    answer(null, '[SAY]Let us practice grammar.[/SAY][NOTE][/NOTE]');
    fireEvent.change(screen.getByRole('combobox', { name: 'Chế độ học' }), {
      target: { value: 'Grammar' },
    });
    expect(await screen.findByText('Let us practice grammar.')).toBeVisible();
    expect(screen.queryByText('Hello, Linh!')).not.toBeInTheDocument();
    expect(requestBody(1)).toMatchObject({
      settings: { mode: 'Grammar' },
      message: null,
      history: [],
    });
  });

  it('shows the waveform until playback finishes and aborts a replay when ending', async () => {
    await startLesson();
    expect(screen.getByRole('img', { name: 'Đang đọc' })).toBeInTheDocument();
    act(() => vi.mocked(docVanBan).mock.calls[0][3]?.());
    expect(screen.queryByRole('img', { name: 'Đang đọc' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Nghe lại' }));
    expect(screen.getByRole('img', { name: 'Đang đọc' })).toBeInTheDocument();
    const signal = vi.mocked(docVanBan).mock.calls[1][2];
    fireEvent.click(screen.getByRole('button', { name: 'Kết thúc' }));
    expect(signal?.aborted).toBe(true);
    expect(screen.getByRole('button', { name: 'Bắt đầu buổi học' })).toBeVisible();
    expect(screen.queryByRole('log')).not.toBeInTheDocument();
  });
});
