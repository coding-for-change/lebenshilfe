import { MemberWarning } from "./member-warning";

export function SchoolMismatchWarning({ names }: { names: string[] }) {
  if (names.length === 0) return null;
  return (
    <MemberWarning>
      <p>
        {names.length === 1
          ? `${names[0]} gehört zu einer anderen Schule als der Pool.`
          : `${names.length} Kinder gehören zu einer anderen Schule als der Pool: ${names.join(", ")}.`}
      </p>
    </MemberWarning>
  );
}
