import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StoryLibrary } from './StoryLibrary';
import { splitParagraphTokens } from './storyTokens';
import type { VocabularyStory, VocabularyStoryCatalog } from './types';

const mockGetStories = vi.fn<() => Promise<VocabularyStoryCatalog>>();
const mockGetStory = vi.fn<(id: string) => Promise<VocabularyStory>>();
const mockSpeak = vi.fn();
const mockStop = vi.fn();

vi.mock('./api', () => ({
  getVocabularyStories: () => mockGetStories(),
  getVocabularyStory: (id: string) => mockGetStory(id),
}));

vi.mock('../speech/audio', () => ({
  docVanBan: (...args: unknown[]) => mockSpeak(...args),
  dungDoc: () => mockStop(),
}));

const sampleCatalog: VocabularyStoryCatalog = {
  version: 'vocabulary-stories.v1',
  accent: 'en-GB',
  review_status: 'ai_authored_unreviewed',
  total: 2,
  categories: [
    { id: 'daily-life', label_vi: 'Đời sống hằng ngày', count: 1 },
    { id: 'technology-and-ai', label_vi: 'Công nghệ & AI', count: 1 },
  ],
  stories: [
    {
      id: 'morning-commute-reset',
      category: 'daily-life',
      category_vi: 'Đời sống hằng ngày',
      title_en: 'The Calm Morning Commute',
      title_vi: 'Buổi sáng đi làm thư thái',
      summary_vi: 'Lan thay đổi thói quen buổi sáng.',
      cefr: 'A2',
      reading_minutes: 2,
      word_count: 2,
      quiz_count: 2,
    },
    {
      id: 'ai-study-partner-balance',
      category: 'technology-and-ai',
      category_vi: 'Công nghệ & AI',
      title_en: 'Using AI Without Losing Your Voice',
      title_vi: 'Dùng AI mà không đánh mất tư duy riêng',
      summary_vi: 'Cách sinh viên tận dụng AI hiệu quả.',
      cefr: 'B2',
      reading_minutes: 2,
      word_count: 2,
      quiz_count: 2,
    },
  ],
};

const sampleStory: VocabularyStory = {
  id: 'morning-commute-reset',
  category: 'daily-life',
  category_vi: 'Đời sống hằng ngày',
  title_en: 'The Calm Morning Commute',
  title_vi: 'Buổi sáng đi làm thư thái',
  summary_vi: 'Lan thay đổi thói quen buổi sáng.',
  cefr: 'A2',
  reading_minutes: 2,
  paragraphs: [
    {
      en: 'Lan follows a simple routine before her daily commute.',
      vi: 'Lan giữ thói quen đơn giản trước chặng đi làm.',
    },
  ],
  words: [
    {
      id: 'routine',
      term: 'routine',
      part_of_speech: 'noun',
      ipa: '/ruːˈtiːn/',
      meaning_vi: 'thói quen hằng ngày',
      memory_tip_vi: 'Gắn với chuỗi việc lặp lại mỗi sáng.',
      example_en: 'A morning routine saves time.',
      example_vi: 'Thói quen buổi sáng giúp tiết kiệm thời gian.',
      cefr: 'A2',
    },
    {
      id: 'commute',
      term: 'commute',
      part_of_speech: 'noun',
      ipa: '/kəˈmjuːt/',
      meaning_vi: 'chặng đường đi làm',
      memory_tip_vi: 'Nhớ cụm daily commute.',
      example_en: 'My daily commute is quiet.',
      example_vi: 'Chặng đường đi làm của tôi yên tĩnh.',
      cefr: 'B1',
    },
  ],
  quiz: [
    {
      prompt_en: 'Lan follows a morning ___.',
      answer_word_id: 'routine',
      explanation_vi: 'routine là thói quen hằng ngày.',
    },
    {
      prompt_en: 'Her daily ___ takes thirty minutes.',
      answer_word_id: 'commute',
      explanation_vi: 'commute là chặng đường đi làm.',
    },
  ],
};

describe('StoryLibrary', () => {
  beforeEach(() => {
    window.localStorage.clear();
    mockGetStories.mockReset();
    mockGetStory.mockReset();
    mockSpeak.mockReset();
    mockStop.mockReset();
  });

  it('splits paragraph text into plain text and highlighted story tokens', () => {
    expect(splitParagraphTokens('No words here', [])).toEqual([
      { text: 'No words here', word: null },
    ]);
    const segments = splitParagraphTokens(sampleStory.paragraphs[0].en, sampleStory.words);
    const matched = segments.filter((seg) => seg.word !== null).map((seg) => seg.word?.id);
    expect(matched).toEqual(['routine', 'commute']);
  });

  it('filters stories by category, level, search and handles reload after error', async () => {
    mockGetStories.mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce(sampleCatalog);

    render(<StoryLibrary speech={true} onPractice={vi.fn()} />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Chưa tải được thư viện truyện');
    fireEvent.click(screen.getByRole('button', { name: 'Thử tải lại thư viện truyện' }));

    expect(await screen.findByText('Buổi sáng đi làm thư thái')).toBeInTheDocument();
    expect(screen.getByText('Dùng AI mà không đánh mất tư duy riêng')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Công nghệ & AI (1)' }));
    expect(screen.queryByText('Buổi sáng đi làm thư thái')).not.toBeInTheDocument();
    expect(screen.getByText('Dùng AI mà không đánh mất tư duy riêng')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Trình độ CEFR'), { target: { value: 'A2' } });
    expect(screen.getByText('Không có truyện nào khớp bộ lọc hiện tại.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Xóa bộ lọc truyện' }));
    expect(screen.getByText('Buổi sáng đi làm thư thái')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Tìm truyện'), { target: { value: 'thư thái' } });
    expect(screen.getByText('Hiển thị 1/2 truyện')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Tất cả (2)' }));
    expect(screen.getByText('Hiển thị 1/2 truyện')).toBeInTheDocument();
  });

  it('opens a story, inspects words, toggles translation, plays audio and completes context quiz', async () => {
    const onPractice = vi.fn();
    mockGetStories.mockResolvedValue(sampleCatalog);
    mockGetStory.mockRejectedValueOnce(new Error('load fail')).mockResolvedValueOnce(sampleStory);
    mockSpeak
      .mockImplementationOnce(
        async (_text: string, _rate: number, _signal: AbortSignal, done: () => void) => {
          done();
        },
      )
      .mockImplementationOnce(() => new Promise(() => undefined))
      .mockRejectedValueOnce(new Error('TTS tạm lỗi'));

    render(<StoryLibrary speech={true} onPractice={onPractice} />);
    fireEvent.click(await screen.findByText('Buổi sáng đi làm thư thái'));

    expect(await screen.findByRole('alert')).toHaveTextContent('Chưa tải được nội dung truyện');
    fireEvent.click(screen.getByRole('button', { name: 'Thử tải lại truyện' }));

    await waitFor(() =>
      expect(screen.getByText('Gắn với chuỗi việc lặp lại mỗi sáng.')).toBeInTheDocument(),
    );

    fireEvent.click(
      within(screen.getByLabelText('Nội dung truyện tiếng Anh')).getByRole('button', {
        name: 'commute',
      }),
    );
    expect(screen.getByText('Nhớ cụm daily commute.')).toBeInTheDocument();

    expect(
      screen.queryByText('Lan giữ thói quen đơn giản trước chặng đi làm.'),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Hiện bản dịch tiếng Việt/i }));
    expect(screen.getByText('Lan giữ thói quen đơn giản trước chặng đi làm.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Nghe phát âm/i }));
    expect(mockSpeak).toHaveBeenCalledWith(
      'commute',
      1,
      expect.any(AbortSignal),
      expect.any(Function),
    );

    fireEvent.click(screen.getByRole('button', { name: /Nghe đọc cả truyện/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Dừng đọc truyện/i }));
    expect(mockStop).toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /Nghe phát âm/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('TTS tạm lỗi');

    fireEvent.click(screen.getByRole('button', { name: 'Luyện nói với từ trong truyện' }));
    expect(onPractice).toHaveBeenCalledWith(sampleStory.words);

    const quizSection = screen.getByLabelText('Ôn tập điền từ theo ngữ cảnh');
    const quizButtons = Array.from(quizSection.querySelectorAll('button'));
    fireEvent.click(quizButtons[0]);
    expect(quizButtons[0]).toHaveAttribute('data-answer-state', 'correct');
    const correctFeedback = screen.getByText(/Chính xác! routine là thói quen hằng ngày./);
    expect(correctFeedback).toHaveAttribute('data-answer-state', 'correct');

    fireEvent.click(quizButtons[2]);
    expect(quizButtons[2]).toHaveAttribute('data-answer-state', 'wrong');
    expect(quizButtons[3]).toHaveAttribute('data-answer-state', 'correct');
    const wrongFeedback = screen.getByText(/Đáp án đúng là “commute”/);
    expect(wrongFeedback).toHaveAttribute('data-answer-state', 'wrong');
    expect(screen.getByText(/Hoàn thành 1\/2 câu ngữ cảnh/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Làm lại bài tập' }));
    expect(screen.queryByText(/Hoàn thành 1\/2 câu ngữ cảnh/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Thư viện truyện/i }));
    expect(await screen.findByText('Đã đọc')).toBeInTheDocument();
    expect(screen.getByText('Đã hoàn thành 1/2 truyện')).toBeInTheDocument();
  });
});
