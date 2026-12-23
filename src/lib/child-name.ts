/** A child's name, as stored. */
export type ChildName = { firstName: string; lastName: string };

function normalize(s: string): string {
  return s.toLowerCase().trim().replace(/\s+/g, " ");
}

/**
 * Whether a typed name is the child's: its "Vorname Nachname" or "Nachname
 * Vorname"; case and extra spaces do not count. Pure, so the server and the
 * entry form read a typed name the same way.
 */
export function isChildNamed(child: ChildName, typed: string): boolean {
  const query = normalize(typed);
  return (
    query === normalize(`${child.firstName} ${child.lastName}`) ||
    query === normalize(`${child.lastName} ${child.firstName}`)
  );
}
