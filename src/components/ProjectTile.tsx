import { ProjectAvatar, type AvatarProject } from './ProjectAvatar';

/** A project's icon, small enough to sit beside its name. */
export function ProjectTile({ project }: { project: AvatarProject }) {
  return (
    <ProjectAvatar project={project} className="w-4 h-4 rounded text-[7px]" shadow="0 1px 1px rgba(0, 0, 0, 0.2)" />
  );
}
