// The "design" block of a batch post: its validation inside a batch, and the stem its image files are named from.
import { slugify, validateDesign } from './spec.mjs';

const NAME_OK = /^[a-z0-9][a-z0-9._-]*$/;
export const stemOf = (post, spec) => spec.name ?? (NAME_OK.test(post.id) ? post.id : slugify(post.id));

// Errors for every design block in a batch (used by the batch validator too). opts: validateDesign's ({ series, ... } of the brand file).
export function validateBatchDesigns(posts, opts = {}) {
  const errors = [];
  (posts ?? []).forEach((p, i) => {
    if (p?.design === undefined) return;
    const where = `post ${p.id ?? `#${i + 1}`}: design`;
    errors.push(...validateDesign(p.design, where, opts));
    if (p.design?.template === 'pagecover') errors.push(`${where}: page-cover makes profile and cover images, not post images, so it cannot be used in a batch`);
  });
  return errors;
}
