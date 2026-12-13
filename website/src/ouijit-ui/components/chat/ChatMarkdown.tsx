import { useMemo } from 'react';
import { renderChatMarkdown } from '../../utils/chatMarkdown';

export function ChatMarkdown({ text }: { text: string }) {
  const html = useMemo(() => renderChatMarkdown(text), [text]);
  if (!html) return null;
  return (
    <div
      className="app-markdown chat-markdown text-sm text-text-primary leading-relaxed break-words"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
