import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Shadowing } from './Shadowing';
import { capture } from './capture';
import { summary } from './practice';
import { wav } from './wav';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('previews both modes without microphone, network or storage', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  render(<Shadowing preview />);
  expect(screen.queryByRole('button', { name: 'Thử chấm mô phỏng' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Đồng ý luyện tập' }));
  expect(screen.getByLabelText('Tự thu khi nghe mẫu xong')).not.toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Thử chấm mô phỏng' }));
  expect(screen.queryByText('Điểm luyện câu · tính từ các cụm')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Cụm kế' }));
  fireEvent.click(screen.getByRole('button', { name: 'Thử chấm mô phỏng' }));
  expect(await screen.findByText('Điểm luyện câu · tính từ các cụm')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Chế độ'), { target: { value: 'words' } });
  expect(screen.getByLabelText('Từ luyện')).toBeInTheDocument();
  expect(fetch).not.toHaveBeenCalled();
});

it('computes the equal mean and sorts weaker chunks first', () => {
  const chunks = [
    { id: 'a', text: 'one' },
    { id: 'b', text: 'two' },
  ];
  expect(summary(chunks, { a: 89 })).toBeNull();
  expect(summary(chunks, { a: 89, b: 70 })).toEqual({
    mean: 79.5,
    ordered: [chunks[1], chunks[0]],
  });
});

it('encodes the canonical PCM header and signed samples byte for byte', async () => {
  const bytes = await new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = reject;
    reader.readAsArrayBuffer(wav([new Int16Array([-32768, 32767])]));
  });
  expect([...bytes]).toEqual([
    82, 73, 70, 70, 40, 0, 0, 0, 87, 65, 86, 69, 102, 109, 116, 32, 16, 0, 0, 0, 1, 0, 1, 0, 128,
    62, 0, 0, 0, 125, 0, 0, 2, 0, 16, 0, 100, 97, 116, 97, 4, 0, 0, 0, 0, 128, 255, 127,
  ]);
});

it('releases a microphone grant that resolves after cancellation', async () => {
  let grant!: (stream: MediaStream) => void;
  const getUserMedia = vi.fn(
    () =>
      new Promise<MediaStream>((r) => {
        grant = r;
      }),
  );
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  const close = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal(
    'AudioContext',
    class {
      audioWorklet = {};
      resume = vi.fn().mockResolvedValue(undefined);
      close = close;
    },
  );
  vi.stubGlobal('AudioWorkletNode', class {});
  const started = vi.fn(),
    done = vi.fn(),
    error = vi.fn(),
    stop = vi.fn();
  const session = capture(6, started, done, error);
  await waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
  session.cancel();
  grant({ getTracks: () => [{ stop }] } as unknown as MediaStream);
  await waitFor(() => expect(stop).toHaveBeenCalledOnce());
  expect(close).toHaveBeenCalledOnce();
  expect(started).not.toHaveBeenCalled();
  expect(done).not.toHaveBeenCalled();
  expect(error).not.toHaveBeenCalled();
});
