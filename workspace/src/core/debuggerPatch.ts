export function validateInput(val: unknown): boolean {
  if (typeof val !== "string") return false;
  return val.trim().length > 0 && val.length <= 4096;
}
