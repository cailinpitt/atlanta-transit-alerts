import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bunchingStories } from '../../scripts/generate-wrapped.js';
import { buildCardHtml, buildIntroHtml } from '../../scripts/wrapped/render-cards.js';
import { fillText } from '../../scripts/wrapped/thread-text.js';
import THREAD_TEXT from '../../scripts/wrapped/thread-text.json' with { type: 'json' };
import { rangeNote } from '../lib/wrapped.js';

const wrapped = JSON.parse(
  readFileSync(resolve(import.meta.dirname, '../../public/data/wrapped-2026.json'), 'utf8'),
);
const stories = new Map(wrapped.sections.flatMap((s) => s.stories).map((s) => [s.id, s]));

// Every string in the data, so nothing user-facing slips through.
function strings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (value && typeof value === 'object')
    for (const v of Object.values(value)) strings(v, out);
  return out;
}

// What a reader sees: no stylesheet, and entities back to characters.
const visible = (html) =>
  html
    .replace(/<style>[\s\S]*?<\/style>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

describe('wrapped copy', () => {
  it('has no semicolons in the generated data', () => {
    expect(strings(wrapped).filter((s) => s.includes(';'))).toEqual([]);
  });

  it('has no semicolons on any card or in any thread post', () => {
    for (const share of wrapped.share) {
      const html =
        share.story_id === 'intro'
          ? buildIntroHtml(wrapped, share.mode)
          : buildCardHtml(stories.get(share.story_id), wrapped, share.mode);
      expect(visible(html)).not.toContain(';');
    }
    expect(strings(THREAD_TEXT).filter((s) => s.includes(';'))).toEqual([]);
  });

  it('fills every thread post from the data, with no typed-in numbers', () => {
    for (const { mode, story_id, values, text } of wrapped.share) {
      expect(fillText(THREAD_TEXT[mode][story_id], values, story_id)).toBe(text);
    }
    expect(() => fillText('There were 12 bunches', {}, 'x')).toThrow(/placeholder/);
    expect(() => fillText('{missing}', {}, 'x')).toThrow(/has no/);
  });

  it('opens each thread with its intro', () => {
    for (const mode of ['bus', 'train']) {
      expect(wrapped.share.find((s) => s.mode === mode).story_id).toBe('intro');
    }
    expect(wrapped.share.some((s) => s.story_id === 'streetcar-vans')).toBe(true);
  });

  it('says a shared unit once', () => {
    expect(rangeNote({ label: '3am', text: '14.1 mph' }, { label: '4pm', text: '8.5 mph' })).toBe(
      'Highest: 3am, 14.1 • Lowest: 4pm, 8.5 mph',
    );
  });

  it('leaves the bunching block out without both sources', () => {
    expect(bunchingStories({ posts: {}, census: null, span: String })).toEqual([]);
  });
});
