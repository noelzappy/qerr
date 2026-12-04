// Pixel sizes and the spacing that goes with each. Story keeps the top 270 px and bottom 350 px clear of the
// Instagram story interface; the others use ordinary margins.
export const SIZES = {
  feed: { name: 'feed', w: 1080, h: 1350, pad: 70, top: 80, fbot: 56, logoH: 32, url: 30 },
  wide: { name: 'wide', w: 1200, h: 675, pad: 56, top: 52, fbot: 40, logoH: 24, url: 22 },
  story: { name: 'story', w: 1080, h: 1920, pad: 72, top: 270, fbot: 350, logoH: 34, url: 30 },
  square: { name: 'square', w: 1080, h: 1080, pad: 72, top: 72, fbot: 56, logoH: 32, url: 28 },
};
export const SIZE_NAMES = Object.keys(SIZES);
export const DEFAULT_SIZES = ['feed'];

