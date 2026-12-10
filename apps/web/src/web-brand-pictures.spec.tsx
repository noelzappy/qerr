// The pictures drawn with the company's brand are forgotten when the brand changes (web/src/lib/company-caches.ts forgetBrandPictures,
// called by the app info's reload, which every brand save, logo and font upload calls): the post editor's design pictures, kept for the
// session, otherwise kept saying "no logo yet" after the logos were uploaded, until a reload of the page.
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../web/src/api';
import { AppInfoProvider, useAppInfo } from '../web/src/app-info';
import { BRAND_PICTURE_RESETS, clearCompanyCaches, COMPANY_CACHE_RESETS, forgetBrandPictures } from '../web/src/lib/company-caches';
import { loadDesignSamples, resetDesignSamplesCache } from '../web/src/pages/batches/editor/use-design-samples';
import { resetSampleCache } from '../web/src/pages/settings/looks/use-look-samples';

const NO_LOGO = 'The brand has no logo yet, so the samples are drawn without one (Settings, Brand)';
const picture = { index: 0, ok: true, image: 'data:image/jpeg;base64,AA' };

// The server as it answers before and after the logos are uploaded; every request is counted.
function server() {
  const asked: string[] = [];
  let logos = false;
  const spy = vi.spyOn(api, 'get').mockImplementation(async (url: string) => {
    asked.push(url);
    if (url.startsWith('/api/looks/designs/')) return { ref: 'shipped:loud', designs: [picture], ...(logos ? {} : { notice: NO_LOGO }) } as never;
    return { name: 'Demo', website: '', timezone: 'UTC', logo: null, appName: 'Qerr' } as never;
  });
  return { asked, upload: () => { logos = true; }, spy };
}

afterEach(() => { vi.restoreAllMocks(); resetDesignSamplesCache(); });

describe('the post editor\'s design pictures after a change of the brand', () => {
  it('are asked for again once forgotten, and the no-logo notice is gone with the logos', async () => {
    const s = server();
    expect((await loadDesignSamples('statement', 'shipped:loud'))?.notice).toBe(NO_LOGO);
    // kept for the session: asked for once
    expect((await loadDesignSamples('statement', 'shipped:loud'))?.notice).toBe(NO_LOGO);
    expect(s.asked.filter((u) => u.startsWith('/api/looks/designs/'))).toHaveLength(1);
    s.upload();
    // without a change of the brand being announced, the kept answer (and its notice) stays
    expect((await loadDesignSamples('statement', 'shipped:loud'))?.notice).toBe(NO_LOGO);
    forgetBrandPictures();
    const after = await loadDesignSamples('statement', 'shipped:loud');
    expect(after?.designs).toEqual([picture]);
    expect(after?.notice).toBeUndefined();
    expect(s.asked.filter((u) => u.startsWith('/api/looks/designs/'))).toHaveLength(2);
  });

  it('are forgotten by the app info\'s reload, the call every brand save and logo upload makes', async () => {
    const s = server();
    let reload = () => {};
    function Grab() { reload = useAppInfo().reload; return null; }
    renderToString(<AppInfoProvider><Grab /></AppInfoProvider>);
    expect((await loadDesignSamples('quote', 'own:clean'))?.notice).toBe(NO_LOGO);
    s.upload();
    reload();
    expect((await loadDesignSamples('quote', 'own:clean'))?.notice).toBeUndefined();
  });

  it('drops an answer still on its way when the brand or the company changes, so the old pictures never come back', async () => {
    for (const change of [forgetBrandPictures, clearCompanyCaches]) {
      resetDesignSamplesCache();
      const asked: Array<(v: unknown) => void> = [];
      let logos = false;
      vi.spyOn(api, 'get').mockImplementation((url: string) => {
        if (!url.startsWith('/api/looks/designs/')) return Promise.resolve({} as never);
        const answer = { ref: 'shipped:loud', designs: [picture], ...(logos ? {} : { notice: NO_LOGO }) };
        return new Promise((resolve) => { asked.push(() => resolve(answer as never)); });
      });
      // asked while the company has no logo (or for the company before a switch); it waits in the render queue
      const late = loadDesignSamples('statement', 'shipped:loud');
      // the logos are uploaded meanwhile (or the person switches company), and the answer arrives after
      logos = true;
      change();
      asked.shift()!(undefined);
      expect(await late).toBeNull();
      // nothing was kept from it: the next ask goes to the server and gets the brand as it is now
      const fresh = loadDesignSamples('statement', 'shipped:loud');
      asked.shift()!(undefined);
      expect((await fresh)?.notice).toBeUndefined();
      vi.restoreAllMocks();
    }
  });

  it('forgets the look samples too, and every brand cache is one a company switch forgets', () => {
    expect(BRAND_PICTURE_RESETS).toContain(resetDesignSamplesCache);
    expect(BRAND_PICTURE_RESETS).toContain(resetSampleCache);
    for (const reset of BRAND_PICTURE_RESETS) expect(COMPANY_CACHE_RESETS).toContain(reset);
  });
});
