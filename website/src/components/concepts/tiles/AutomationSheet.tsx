import { Screenshot } from '../../site/Screenshot';
import { Slab } from './DiffSheet';

/** Regions of the automation capture in its own px, 1392 by 912: [x, y, width, height]. */
type Region = [number, number, number, number];
const WINDOW: Region = [56, 38, 1280, 800];
const LIST: Region = [66, 180, 244, 86];
const INSTRUCTIONS: Region = [345, 416, 686, 90];
const TRIGGER: Region = [345, 575, 686, 74];

function Cut({ region: [x, y, width, height] }: { region: Region }) {
  return (
    <div className="ct-cut" style={{ width, height }}>
      <Screenshot name="automation" alt="" style={{ left: -x, top: -y }} />
    </div>
  );
}

/** The automation's page as one sheet, with parts of it lifted off where they lie. */
export function AutomationSheet() {
  return (
    <div className="ct-automation-sheet">
      <Slab depth={3} radius={19} cast={[22, 30, 46]} className="ct-sheet">
        <Cut region={WINDOW} />
      </Slab>
      <div className="ct-pinned ct-pinned--list">
        <Slab depth={2} radius={10} cast={[26, 38, 36]} className="ct-lifted">
          <Cut region={LIST} />
        </Slab>
      </div>
      <div className="ct-pinned ct-pinned--job">
        <Slab depth={2} radius={13} cast={[30, 44, 40]} className="ct-lifted">
          <Cut region={INSTRUCTIONS} />
        </Slab>
      </div>
      <div className="ct-pinned ct-pinned--trigger">
        <Slab depth={2} radius={13} cast={[26, 38, 36]} className="ct-lifted">
          <Cut region={TRIGGER} />
        </Slab>
      </div>
    </div>
  );
}
