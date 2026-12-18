import { useState } from 'react';
import { Check, X } from 'lucide-react';
import type { VocabularyWord } from './types';

export function Flashcards({ words }: { words: VocabularyWord[] }) {
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const word = words[index];
  if (!word) return <p>Không có từ để ôn theo bộ lọc này.</p>;
  function move(step: number) {
    setIndex((current) => (current + step + words.length) % words.length);
    setFlipped(false);
  }
  return (
    <section className="vocabulary-study" aria-label="Thẻ ghi nhớ">
      <p>
        Thẻ {index + 1}/{words.length}
      </p>
      <button
        className="vocabulary-flashcard"
        aria-pressed={flipped}
        onClick={() => setFlipped(!flipped)}
      >
        <span lang="en">{word.term}</span>
        <span>{flipped ? word.meaning_vi : word.ipa}</span>
        <small>{flipped ? 'Bấm để xem mặt trước' : 'Bấm để xem nghĩa'}</small>
      </button>
      {flipped && (
        <p>
          <span lang="en">{word.example_en}</span>
          <br />
          {word.example_vi}
        </p>
      )}
      <div className="vocabulary-actions">
        <button className="tutor-button" onClick={() => move(-1)}>
          Thẻ trước
        </button>
        <button className="tutor-button" onClick={() => move(1)}>
          Thẻ tiếp
        </button>
      </div>
    </section>
  );
}

export function QuickQuiz({ words }: { words: VocabularyWord[] }) {
  const [index, setIndex] = useState(0);
  const [answer, setAnswer] = useState<string | null>(null);
  const [correct, setCorrect] = useState(0);
  const unique = words.filter(
    (word, position) =>
      words.findIndex((other) => other.meaning_vi === word.meaning_vi) === position,
  );
  const questions = unique.slice(0, 5);
  if (unique.length < 4)
    return <p>Cần ít nhất 4 nghĩa khác nhau để tạo trắc nghiệm. Hãy mở rộng bộ lọc.</p>;
  const word = questions[index];
  if (!word)
    return (
      <section className="vocabulary-study" aria-label="Kết quả tự ôn">
        <h3>Đã ôn {questions.length} câu</h3>
        <p role="status">
          Đúng {correct}/{questions.length} câu.
        </p>
        <button
          className="tutor-button"
          onClick={() => {
            setIndex(0);
            setCorrect(0);
            setAnswer(null);
          }}
        >
          Ôn lại trắc nghiệm
        </button>
      </section>
    );
  const choices = [word, ...unique.filter((other) => other.id !== word.id).slice(0, 3)];
  const offset = index % choices.length;
  const ordered = [...choices.slice(offset), ...choices.slice(0, offset)];
  return (
    <section className="vocabulary-study" aria-label="Trắc nghiệm nhanh">
      <p>
        Câu {index + 1}/{questions.length} · Chọn nghĩa phù hợp
      </p>
      <h3 lang="en">{word.term}</h3>
      <div className="vocabulary-choices">
        {ordered.map((choice) => {
          const isChosen = answer === choice.id;
          const isRight = choice.id === word.id;
          const answerState =
            answer === null ? undefined : isRight ? 'correct' : isChosen ? 'wrong' : undefined;
          return (
            <button
              className="tutor-button quiz-choice-button"
              key={choice.id}
              data-answer-state={answerState}
              disabled={answer !== null}
              onClick={() => {
                setAnswer(choice.id);
                if (choice.id === word.id) setCorrect((value) => value + 1);
              }}
            >
              <span>{choice.meaning_vi}</span>
              {answerState === 'correct' && <Check size={16} aria-hidden="true" />}
              {answerState === 'wrong' && <X size={16} aria-hidden="true" />}
            </button>
          );
        })}
      </div>
      {answer !== null && (
        <>
          <p
            role="status"
            className="quiz-feedback"
            data-answer-state={answer === word.id ? 'correct' : 'wrong'}
          >
            {answer === word.id ? 'Chính xác.' : `Nghĩa phù hợp: ${word.meaning_vi}.`}
          </p>
          <p lang="en">{word.example_en}</p>
          <button
            className="tutor-button"
            onClick={() => {
              setIndex(index + 1);
              setAnswer(null);
            }}
          >
            Câu tiếp
          </button>
        </>
      )}
    </section>
  );
}
