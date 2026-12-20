import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { VoiceRoomStage } from './VoiceRoomStage';

describe('VoiceRoomStage', () => {
  function renderStage(overrides: Partial<Parameters<typeof VoiceRoomStage>[0]> = {}) {
    const props = {
      voiceState: 'listening' as const,
      muted: false,
      level: 0.4,
      caption: '',
      transcriptOpen: false,
      onToggleTranscript: vi.fn(),
      ...overrides,
    };
    return { ...render(<VoiceRoomStage {...props} />), props };
  }

  it('renders minimal voice room with turn headline and no persona strip or timer', () => {
    renderStage();
    expect(screen.getByText('Đến lượt bạn nói…')).toBeInTheDocument();
    expect(screen.queryByRole('timer')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('group', { name: 'Phong cách trò chuyện của Mate' }),
    ).not.toBeInTheDocument();
  });

  it('shows muted state cleanly', () => {
    renderStage({ muted: true });
    expect(screen.getByText('Micro đang tắt')).toBeInTheDocument();
  });
});
