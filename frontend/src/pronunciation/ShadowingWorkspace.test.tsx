import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { apiFetch } from '../api/database';
import { ShadowingWorkspace } from './ShadowingWorkspace';

vi.mock('../api/database', () => ({ apiFetch: vi.fn() }));

const mic = vi.hoisted(() => ({
  start: vi.fn(),
  cancel: vi.fn(),
  finish: vi.fn(),
}));
vi.mock('./capture', () => ({ useCapture: () => mic }));

const mockLessonsResponse = {
  label: 'AI tạo, chưa thẩm định',
  pass_threshold: 80,
  levels: ['A1', 'A2', 'B1', 'B2', 'C1'],
  topics: ['Giao tiếp hằng ngày', 'Công nghệ tiên phong'],
  lessons: [
    {
      id: 'a1-lesson-1',
      order: 1,
      level: 'A1',
      topic_vi: 'Giao tiếp hằng ngày',
      title: 'Morning Greetings',
      title_vi: 'Chào hỏi buổi sáng',
      focus_vi: 'Nối âm câu hỏi.',
      sentence_count: 2,
      youtube_id: 'YfvD3KpHY2A',
      youtube_title: 'VOA Pronunciation',
      youtube_channel: 'VOA Learning English',
      youtube_start: 10,
    },
    {
      id: 'c1-lesson-3',
      order: 3,
      level: 'C1',
      topic_vi: 'Công nghệ tiên phong',
      title: 'Decentralization and AI',
      title_vi: 'Phân quyền và AI',
      focus_vi: 'Trọng âm học thuật.',
      sentence_count: 2,
    },
  ],
};

const mockLessonDetail = {
  ...mockLessonsResponse.lessons[0],
  sentences: [
    {
      id: 's-1',
      index: 0,
      text: 'Good morning, how are you?',
      start_ms: 0,
      end_ms: 2500,
      translation_vi: 'Chào buổi sáng, bạn khỏe không?',
    },
    {
      id: 's-2',
      index: 1,
      text: "I'm going to the store.",
      start_ms: 2800,
      end_ms: 5300,
      translation_vi: 'Tôi đang đi tới cửa hàng.',
    },
  ],
};

const mockInitialProgress = {
  available: true,
  pass_threshold: 80,
  streak_days: 4,
  total_speaking_seconds: 125,
  total_attempts: 9,
  frequent_missed_words: ['the'],
  lessons: [
    {
      lesson_id: 'a1-lesson-1',
      last_sentence_index: 1,
      completed_sentences: 1,
      total_sentences: 2,
      completion_percent: 50,
      average_accuracy: 92,
      best_scores: { 's-1': 92 },
      missed_words: ['the'],
      updated_at: '2026-12-15T01:00:00',
    },
  ],
  recent_attempts: [
    {
      attempt_id: 1,
      lesson_id: 'a1-lesson-1',
      sentence_id: 's-1',
      mode: 'repeat' as const,
      accuracy: 92,
      passed: true,
      speed_ratio: 1.02,
      audio_seconds: 3,
      feedback_vi: 'Độ khớp nội dung đạt 92%.',
      created_at: '2026-12-15T01:00:00',
    },
  ],
};

let lastAudio: {
  paused: boolean;
  onended: (() => void) | null;
  pause: ReturnType<typeof vi.fn>;
  play: ReturnType<typeof vi.fn>;
} | null = null;

beforeEach(() => {
  lastAudio = null;
  vi.stubGlobal(
    'Audio',
    class {
      paused = false;
      currentTime = 0;
      onended: (() => void) | null = null;
      onerror: (() => void) | null = null;
      pause = vi.fn(() => {
        this.paused = true;
      });
      play = vi.fn(() => {
        this.paused = false;
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        lastAudio = this;
        return Promise.resolve();
      });
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = vi.fn(() => 'blob:shadowing-test');
      static revokeObjectURL = vi.fn();
    },
  );
  vi.mocked(apiFetch).mockImplementation(async (path) => {
    if (path.includes('/api/shadowing/lessons/')) return Response.json(mockLessonDetail);
    if (path.includes('/api/shadowing/lessons')) return Response.json(mockLessonsResponse);
    if (path.includes('/api/shadowing/progress')) return Response.json(mockInitialProgress);
    if (path.includes('/api/speech/tts')) return new Response('mp3-bytes');
    if (path.includes('/api/shadowing/attempts')) {
      return Response.json({
        metric_label: 'Độ khớp nội dung',
        lesson_id: 'a1-lesson-1',
        sentence_id: 's-2',
        mode: 'simultaneous',
        reference_text: "I'm going to the store.",
        transcript: 'I am going to store',
        normalized_reference: 'i am going to the store',
        normalized_transcript: 'i am going to store',
        accuracy: 83.3,
        pass_threshold: 80,
        passed: true,
        correct_count: 5,
        substituted_count: 0,
        missing_count: 1,
        extra_count: 0,
        learner_duration_ms: 2500,
        reference_duration_ms: 2500,
        speed_ratio: 1.0,
        words: [
          { status: 'correct', expected: 'i', spoken: 'i' },
          { status: 'correct', expected: 'am', spoken: 'am' },
          { status: 'correct', expected: 'going', spoken: 'going' },
          { status: 'correct', expected: 'to', spoken: 'to' },
          { status: 'missing', expected: 'the', spoken: null },
          { status: 'correct', expected: 'store', spoken: 'store' },
        ],
        feedback_vi: "Độ khớp nội dung đạt 83.3%. Bạn còn bỏ sót: 'the'.",
        persisted: true,
      });
    }
    return Response.json({});
  });
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('resumes unfinished sentence from P1 progress, plays/pauses, supports simultaneous mode, meter and word symbols', async () => {
  render(<ShadowingWorkspace />);

  // 1. Restores P1 streak, speaking time & resumes at sentence index 1 ("I'm going to the store.")
  expect(await screen.findByText('Chuỗi luyện: 4 ngày')).toBeInTheDocument();
  expect(screen.getByText('Thời gian nói: 2 phút 5s')).toBeInTheDocument();
  expect(
    await screen.findByRole('heading', { name: "I'm going to the store." }),
  ).toBeInTheDocument();

  // 2. Player Play -> Pause -> Resume + speed 0.75x & subtitle toggles
  fireEvent.change(screen.getByLabelText('Tốc độ phát'), { target: { value: '0.75' } });
  fireEvent.click(screen.getByRole('button', { name: 'Phát mẫu' }));
  expect(await screen.findByRole('button', { name: 'Tạm dừng' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Tạm dừng' }));
  expect(lastAudio?.pause).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: 'Tiếp tục phát' })).toBeInTheDocument();

  fireEvent.click(screen.getByLabelText('Phụ đề tiếng Anh'));
  expect(screen.getByText('Nghe kỹ và nói nhại theo câu mẫu…')).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText('Phụ đề tiếng Anh'));

  // 3. Simultaneous Shadowing mode shows headphone reminder and records while audio plays
  fireEvent.click(screen.getByRole('button', { name: '2. Shadowing đồng thời' }));
  expect(screen.getByRole('note')).toHaveTextContent('đeo tai nghe');

  fireEvent.click(screen.getByRole('button', { name: 'Phát & ghi âm đồng thời' }));
  await waitFor(() => expect(mic.start).toHaveBeenCalledOnce());
  expect(lastAudio?.paused).toBe(false);

  // Trigger onStart & onLevel(65%) -> live volume meter updates
  const [, onStart, onDone, , onLevel] = mic.start.mock.lastCall!;
  act(() => {
    onStart();
    onLevel(65);
  });
  const meter = screen.getByRole('progressbar', { name: 'Mức âm lượng micro' });
  expect(meter).toHaveAttribute('aria-valuenow', '65');

  // Finish recording -> scores content-match ("Độ khớp nội dung: 83.3%") with missing [the] in red
  act(() => {
    onDone(new Blob(['wav-bytes'], { type: 'audio/wav' }));
  });
  expect(await screen.findByText(/Độ khớp nội dung: 83.3%/)).toBeInTheDocument();
  const wordList = screen.getByRole('list', { name: 'Từ đã đối chiếu' });
  const missingChip = wordList.querySelector('[data-word-status="missing"]');
  expect(missingChip).not.toBeNull();
  expect(missingChip).toHaveClass('is-mispronounced');
  expect(missingChip).toHaveTextContent('[the]');
  expect(missingChip).toHaveTextContent('Thiếu');
});

it('recovers cleanly from STT errors without showing a 0% score and supports keyboard navigation', async () => {
  render(<ShadowingWorkspace />);
  await screen.findByRole('heading', { name: "I'm going to the store." });

  // ArrowLeft moves from sentence 2 back to sentence 1
  fireEvent.keyDown(window, { key: 'ArrowLeft' });
  expect(screen.getByRole('heading', { name: 'Good morning, how are you?' })).toBeInTheDocument();

  // Simulate STT 504 timeout -> shows Vietnamese alert + Thử lại button, NO 0% score
  vi.mocked(apiFetch).mockImplementationOnce(async () =>
    Response.json({ detail: 'Quá thời gian chờ STT.' }, { status: 504 }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu ghi âm' }));
  const [, onStart, onDone] = mic.start.mock.lastCall!;
  act(() => {
    onStart();
    onDone(new Blob(['wav'], { type: 'audio/wav' }));
  });
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Quá thời gian chờ STT.');
  expect(screen.getByRole('button', { name: 'Thử lại' })).toBeInTheDocument();
  expect(screen.queryByText(/Độ khớp nội dung: 0%/)).toBeNull();
});

it('renders live waveform, noisy environment warning, Easy/Strict modes, "Máy nghe được" and blocks pure-noise captures from calling STT', async () => {
  render(<ShadowingWorkspace />);
  await screen.findByRole('heading', { name: "I'm going to the store." });

  // Switch scoring mode to Strict (90%) and open mic noise settings
  fireEvent.change(screen.getByLabelText('Mức chấm điểm'), { target: { value: 'strict' } });
  expect(screen.getByLabelText('Ngưỡng đạt phần trăm')).toHaveValue(90);

  fireEvent.click(screen.getByRole('button', { name: 'Cài đặt lọc ồn micro' }));
  expect(screen.getByLabelText('Lọc tạp âm trình duyệt (noiseSuppression)')).toBeChecked();

  // Start recording -> emit waveform, noisy warning & track.getSettings()
  fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu ghi âm' }));
  const [, onStart, onDone, , onLevel, options] = mic.start.mock.lastCall!;
  act(() => {
    onStart();
    onLevel(55);
    options.onTrackSettings({
      noiseSuppression: true,
      echoCancellation: true,
      autoGainControl: true,
      sampleRate: 48000,
    });
    options.onWarning('too_noisy');
    options.onWaveform(Array.from({ length: 16 }, (_, i) => 20 + i * 3));
  });

  expect(screen.getByRole('img', { name: 'Sóng âm khi ghi' })).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('khá ồn');
  expect(screen.getByText(/NS=true · EC=true · AGC=true · 48000Hz/)).toBeInTheDocument();

  // Pure noise / no foreground speech -> null blob with 'too_noisy', ZERO /attempts API calls!
  const callsBefore = vi.mocked(apiFetch).mock.calls.length;
  act(() => {
    onDone(null, 'too_noisy');
  });
  expect(vi.mocked(apiFetch).mock.calls.length).toBe(callsBefore);
  expect(screen.getByRole('alert')).toHaveTextContent('không tính điểm');
  expect(screen.queryByText(/Độ khớp nội dung: 0%/)).toBeNull();

  // Retry with real speech -> shows "Máy nghe được:" + Nghe lại bản thu + Đọc lại
  fireEvent.click(screen.getByRole('button', { name: 'Bắt đầu ghi âm' }));
  const [, onStart2, onDone2] = mic.start.mock.lastCall!;
  act(() => {
    onStart2();
    onDone2(new Blob(['wav-bytes'], { type: 'audio/wav' }));
  });
  expect(await screen.findByText('Máy nghe được:')).toBeInTheDocument();
  expect(screen.getByText('“I am going to store”')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Nghe lại bản thu' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Đọc lại' })).toBeInTheDocument();
});

it('shows stable VAD phase, gentle fallback notice, 3-way VAD selector, and push-to-talk hold/release', async () => {
  render(<ShadowingWorkspace />);
  await screen.findByRole('heading', { name: "I'm going to the store." });

  // Open settings and verify 3-way VAD selector defaults to silero
  fireEvent.click(screen.getByRole('button', { name: 'Cài đặt lọc ồn micro' }));
  const vadSelect = screen.getByLabelText('Bộ nhận diện giọng nói (VAD)') as HTMLSelectElement;
  expect(vadSelect.value).toBe('silero');

  // Enable push-to-talk fallback mode
  fireEvent.click(screen.getByLabelText(/Giữ để nói/));
  const pttButton = screen.getByRole('button', { name: 'Giữ để nói' });
  fireEvent.pointerDown(pttButton);
  expect(mic.start).toHaveBeenCalledOnce();
  const [, onStart, , , , options] = mic.start.mock.lastCall!;
  expect(options.pushToTalk).toBe(true);

  act(() => {
    onStart();
    options.onVadFallback('silero', 'adaptive_spectral', 'wasm_error');
    options.onVadPhase('waiting');
  });
  expect(screen.getByRole('note')).toHaveTextContent('phổ giọng nói');
  expect(document.querySelector('[data-vad-phase="waiting"]')).not.toBeNull();

  act(() => {
    options.onVadPhase('listening');
  });
  expect(document.querySelector('[data-vad-phase="listening"]')).not.toBeNull();

  // Release button finishes recording manually
  fireEvent.pointerUp(screen.getByRole('button', { name: 'Đang thu — thả ra để dừng' }));
  expect(mic.finish).toHaveBeenCalledOnce();
});
