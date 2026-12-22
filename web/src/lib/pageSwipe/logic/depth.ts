import { DEPTH_SHIFT } from "../config";

/** `covered` is how much of the page beneath the page in front hides, from 0 to 1. */
export function depth(covered: number, width: number): { front: number; under: number; shade: number } {
  return { front: (1 - covered) * width, under: -DEPTH_SHIFT * covered * width, shade: covered };
}
