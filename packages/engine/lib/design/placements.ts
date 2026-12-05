// Where a design draws a picture: the post's main picture, a full-bleed background, or a smaller element (a cut-out, a graphic).
// The one list: the AI library's usage rules (packages/ai/src/rules.ts) import it, and a vault picture's `placements` hold these.
export const PLACEMENTS = Object.freeze(['main', 'background', 'element'] as const);
export type Placement = (typeof PLACEMENTS)[number];
