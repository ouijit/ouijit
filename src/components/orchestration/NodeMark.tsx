import { Icon } from '../terminal/Icon';
import { Tile } from '../sidebar/ChatBubble';
import { AutomationMark } from '../sidebar/AutomationRow';
import { DIM } from '../sidebar/SidebarRows';
import type { GNode } from './graph';

function Glyph({ name }: { name: string }) {
  return (
    <span className="w-4 h-4 flex items-center justify-center shrink-0" style={{ color: DIM }}>
      <Icon name={name} className="w-3.5 h-3.5" />
    </span>
  );
}

export function NodeMark({ node }: { node: GNode }) {
  switch (node.kind) {
    case 'auto': {
      const state = node.ref.kind === 'auto' ? node.ref.automation.state : 'active';
      return <AutomationMark stopped={state === 'paused' || state === 'draft'} />;
    }
    case 'pr':
      return <Glyph name="git-pull-request" />;
    case 'machine':
      return <Glyph name="desktop" />;
    case 'group':
      if (!node.loose) return <Glyph name={node.children.length ? 'list-bullets' : 'stack'} />;
      return <Tile projectPath={node.projectPath ?? ''} chat={false} />;
    default:
      return <Tile projectPath={node.projectPath ?? ''} chat={node.chat} />;
  }
}
