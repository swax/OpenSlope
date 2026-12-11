import { mapPath } from '../navigation';
import { confirmAction } from '../ui/components/prompts';
import { toast } from '../ui/components/toast';

/** Confirm before creating a server mountain. The editor flushes its current project before navigating. */
export async function reviseServerReference(
  reference: string,
  name: string,
  navigate: (url: string) => void | Promise<void> = url => location.assign(url),
) {
  const confirmed = await confirmAction({
    title: 'Rev reference map?',
    body: `Slopesmith will create an editable revision of ${name} on the server and open it in the editor. This might take a minute.`,
    confirmLabel: 'Create server revision',
  });
  if (!confirmed) return;
  toast(`Creating a server revision of ${name}…`, 'info', 0);
  // This request always targets the server, including from a browser-local editor.
  const response = await fetch('/api/projects/revise-reference', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ reference }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error || `Could not create the server revision (${response.status}).`);
  }
  const { project } = (await response.json()) as { project: { id: string; name: string } };
  toast(`Created ${project.name} on the server.`, 'ok');
  try {
    await navigate(`${mapPath('editor', project.name)}?${new URLSearchParams({ project: project.id })}`);
  } catch (error) {
    throw new Error(
      `Created ${project.name}. You can open it from Maps. ${error instanceof Error ? error.message : error}`,
      {
        cause: error,
      },
    );
  }
}
