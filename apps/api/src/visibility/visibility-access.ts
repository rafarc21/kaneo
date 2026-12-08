// What a caller may see across the two internal-visibility gates. Kept as a
// plain shape (not a boolean) because a role can hold one grant without the
// other (e.g. a role that reads internal tasks but not internal comments).
export type VisibilityAccess = {
  tasks: boolean;
  comments: boolean;
};

export const FULL_VISIBILITY: VisibilityAccess = {
  tasks: true,
  comments: true,
};

export const SHARED_ONLY: VisibilityAccess = {
  tasks: false,
  comments: false,
};
