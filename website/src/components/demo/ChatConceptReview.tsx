import { useEffect, useState, type CSSProperties } from 'react';
import { HomeChatScene, TaskAskScene } from './ChatScenes';
import { CHAT_CONCEPTS, DEFAULT_CONCEPT } from './chatConcepts';

const BAR: CSSProperties = {
  position: 'sticky',
  top: 0,
  zIndex: 50,
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  padding: '6px 12px',
  background: '#f3f3f3',
  borderBottom: '1px solid #d0d0d0',
  font: '12px/1.4 -apple-system, BlinkMacSystemFont, system-ui, sans-serif',
  color: '#222',
};

const button = (on: boolean): CSSProperties => ({
  font: 'inherit',
  padding: '2px 8px',
  border: '1px solid #b8b8b8',
  borderRadius: 3,
  background: on ? '#222' : '#fff',
  color: on ? '#fff' : '#222',
  cursor: 'pointer',
});

export function ChatConceptReview() {
  const [id, setId] = useState(DEFAULT_CONCEPT.id);

  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get('concept');
    if (fromUrl && CHAT_CONCEPTS.some((c) => c.id === fromUrl)) setId(fromUrl);
  }, []);

  const pick = (next: string) => {
    setId(next);
    const url = new URL(window.location.href);
    url.searchParams.set('concept', next);
    window.history.replaceState(null, '', url);
  };

  const concept = CHAT_CONCEPTS.find((c) => c.id === id) ?? DEFAULT_CONCEPT;

  return (
    <>
      <div style={BAR}>
        <span style={{ color: '#666', marginRight: 4 }}>concept</span>
        {CHAT_CONCEPTS.map((c) => (
          <button key={c.id} type="button" style={button(c.id === id)} onClick={() => pick(c.id)}>
            {c.label}
          </button>
        ))}
        <code style={{ marginLeft: 'auto', color: '#666' }}>?concept={concept.id}</code>
      </div>
      <section
        key={concept.id}
        style={{ maxWidth: 1300, margin: '0 auto', padding: '32px 9px', display: 'flex', flexDirection: 'column', gap: 48 }}
      >
        <div data-scene="home">
          <HomeChatScene concept={concept} />
        </div>
        <div data-scene="task">
          <TaskAskScene concept={concept} />
        </div>
      </section>
    </>
  );
}
