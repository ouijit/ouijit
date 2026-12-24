import { useEffect, useRef, useState, type DragEvent } from 'react';
import { useAppStore } from '../../stores/appStore';
import {
  MAX_PROJECT_ICON_BYTES,
  MAX_PROJECT_ICON_MB,
  MAX_PROJECT_ICON_MEGAPIXELS,
  projectIconColor,
  stringToColor,
} from '../../utils/projectIcon';
import type { ProjectIconProblem, ProjectIconResult } from '../../types';
import { ProjectAvatar } from '../ProjectAvatar';
import { machineHostOf } from '../../stores/machineStore';
import { PRODUCT_NAME } from '../../appIdentity';

type Problem = ProjectIconProblem | 'failed';

const PROBLEM_HINTS: Record<Problem, string> = {
  format: 'That file can’t be used. Choose a PNG or JPEG.',
  size: `That image is over ${MAX_PROJECT_ICON_MB} MB.`,
  pixels: `That image is over ${MAX_PROJECT_ICON_MEGAPIXELS} megapixels.`,
  project: `This project is no longer in ${PRODUCT_NAME}.`,
  machine: 'A project on a machine shows its initials.',
  failed: 'That didn’t work. Try again.',
};

async function refreshProjects(): Promise<void> {
  useAppStore.getState().setProjects(await window.api.refreshProjects());
}

export function ProjectIconSection({ projectPath }: { projectPath: string }) {
  const project = useAppStore((s) => s.projects.find((p) => p.path === projectPath));
  const resolvedColor = project ? projectIconColor(project) : '#000000';

  // Local state drives the live preview while dragging in the OS color panel;
  // the DB write is debounced so we don't rescan projects on every tick.
  const [color, setColor] = useState(resolvedColor);
  const [dragging, setDragging] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const persistTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setColor(resolvedColor);
  }, [resolvedColor]);

  useEffect(() => () => clearTimeout(persistTimer.current ?? undefined), []);

  if (!project) return null;

  const isCustomColor = project.iconColor != null;
  const hasImage = !!project.iconUrl;
  const onMachine = !!machineHostOf(projectPath);

  const persistColor = async (next: string | null) => {
    await window.api.setProjectIconColor(projectPath, next);
    await refreshProjects();
  };

  const pickColor = (next: string) => {
    setColor(next);
    clearTimeout(persistTimer.current ?? undefined);
    persistTimer.current = setTimeout(() => void persistColor(next), 150);
  };

  const resetColor = () => {
    clearTimeout(persistTimer.current ?? undefined);
    setColor(stringToColor(project.name));
    void persistColor(null);
  };

  const applyIcon = async (change: Promise<ProjectIconResult>) => {
    const result = await change.catch(() => null);
    if (!result) {
      setProblem('failed');
      return;
    }
    setProblem(result.success ? null : result.problem);
    if (result.success || result.problem === 'project') await refreshProjects();
  };

  const takeFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_PROJECT_ICON_BYTES) {
      setProblem('size');
      return;
    }
    await applyIcon(file.arrayBuffer().then((bytes) => window.api.setProjectIcon(projectPath, new Uint8Array(bytes))));
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    void takeFile(event.dataTransfer.files[0]);
  };

  const imageHint = problem
    ? PROBLEM_HINTS[problem]
    : dragging
      ? 'Drop to use it as the icon.'
      : hasImage
        ? 'Shown in place of the initial.'
        : 'A PNG or JPEG, cropped to a square.';

  return (
    <div className="glass-bevel relative border border-bezel-panel rounded-[14px] overflow-hidden divide-y divide-separator bg-terminal-bg">
      {!onMachine && (
        <div
          className={`flex items-center gap-4 px-4 py-4 transition-colors ${dragging ? 'bg-accent/[0.08]' : ''}`}
          onDragEnter={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragOver={(e) => e.preventDefault()}
          onDragLeave={(e) => {
            // Also fires when the pointer moves onto a child of the row.
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
          }}
          onDrop={onDrop}
        >
          {dragging ? (
            <div className="w-12 h-12 shrink-0 rounded-md border border-dashed border-accent/70 bg-accent/[0.06]" />
          ) : (
            <ProjectAvatar project={{ ...project, iconColor: color }} size={48} />
          )}
          <div className="flex-1 min-w-0">
            <div className="text-sm text-text-primary">Image</div>
            <div className={`text-xs mt-0.5 ${problem ? 'text-error' : 'text-text-tertiary'}`}>{imageHint}</div>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {hasImage && (
              <button
                type="button"
                onClick={() => void applyIcon(window.api.clearProjectIcon(projectPath))}
                className="text-xs text-text-tertiary hover:text-text-primary outline-none focus-visible:underline"
              >
                Remove
              </button>
            )}
            <button type="button" className="btn-secondary btn-compact" onClick={() => fileInput.current?.click()}>
              {hasImage ? 'Replace…' : 'Choose…'}
            </button>
            <input
              ref={fileInput}
              type="file"
              accept=".png,.jpg,.jpeg"
              aria-label="Project image"
              className="hidden"
              onChange={(e) => {
                void takeFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </div>
        </div>
      )}
      {!hasImage && (
        <label
          className="group flex items-center gap-4 px-4 py-3 transition-colors hover:bg-ink/[0.03]"
          title="Choose a color"
        >
          <div className="flex-1 min-w-0">
            <div className="text-sm text-text-primary">Color</div>
            <div className="text-xs text-text-tertiary mt-0.5">Behind the initial.</div>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {isCustomColor && (
              <button
                type="button"
                // Inside the row label; preventDefault stops the click from also opening the color picker.
                onClick={(e) => {
                  e.preventDefault();
                  resetColor();
                }}
                className="text-xs text-text-tertiary hover:text-text-primary outline-none focus-visible:underline"
              >
                Automatic
              </button>
            )}
            <span
              className="relative w-6 h-6 rounded-full overflow-hidden border border-ink/15 transition-colors group-hover:border-ink/30"
              style={{ backgroundColor: color }}
            >
              <input
                type="color"
                aria-label="Icon color"
                value={color}
                onChange={(e) => pickColor(e.target.value)}
                className="absolute inset-0 w-full h-full opacity-0"
              />
            </span>
          </div>
        </label>
      )}
    </div>
  );
}
