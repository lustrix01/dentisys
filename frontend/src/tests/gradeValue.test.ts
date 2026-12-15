import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import GradeValue, { lectureHoverSteps } from '../components/GradeValue.ts';
import { gwaToDescription } from '../utils/gradeHelper.ts';

test('gwaToDescription maps all grade bands including Failed for grades above 3.0', () => {
  assert.equal(gwaToDescription(1.0), 'Excellent');
  assert.equal(gwaToDescription(1.5), 'Very Good');
  assert.equal(gwaToDescription(2.0), 'Good');
  assert.equal(gwaToDescription(2.5), 'Satisfactory');
  assert.equal(gwaToDescription(2.75), 'Fair');
  assert.equal(gwaToDescription(3.0), 'Passing');
  assert.equal(gwaToDescription(5.0), 'Failed');
});

test('GradeValue renders numeric passing/remedial grades inline and exposes plain rating-number steps as an accessible tooltip', () => {
  const html = renderToStaticMarkup(React.createElement(GradeValue, { percentage: 84, raw: 83.77, className: 'font-mono' }, '2.5'));
  assert.match(html, />2\.5<span/);
  assert.match(html, /83\.77 \u2192 84 \u2192 2\.5/);
  assert.doesNotMatch(html, /83\.77%|84%/);
  assert.match(html, /tabindex="0"/i);
  const describedBy = html.match(/aria-describedby="([^"]+)"/)?.[1];
  assert.ok(describedBy);
  assert.match(html, new RegExp(`id="${describedBy}"`));
  assert.match(html, /font-mono/);
});

test('GradeValue renders numeric inline for passing/remedial bands and Failed only for grades above 3.0', () => {
  const cases: Array<[number, string, string]> = [
    [1.0, '1.0', '1\\.0'],
    [1.5, '1.5', '1\\.5'],
    [1.9, '1.9', '1\\.9'],
    [2.5, '2.5', '2\\.5'],
    [2.7, '2.7', '2\\.7'],
    [3.0, '3.0', '3\\.0'],
    [5.0, '5.0', 'Failed'],
  ];
  for (const [grade, child, expected] of cases) {
    const html = renderToStaticMarkup(React.createElement(GradeValue, { percentage: null, grade }, child));
    assert.match(html, new RegExp(`>${expected}<span`));
  }
  const fallbackFormatted = renderToStaticMarkup(React.createElement(GradeValue, { percentage: 94, grade: 1.5 }));
  assert.match(fallbackFormatted, />1\.5<span/);
  assert.match(fallbackFormatted, /94 \u2192 1\.5/);
});

test('GradeValue wraps grade-only values with numeric tooltip and leaves non-numeric text unwrapped', () => {
  const gradeOnly = renderToStaticMarkup(React.createElement(GradeValue, { percentage: null, grade: 2.5 }, '2.5'));
  assert.match(gradeOnly, />2\.5<span/);
  assert.match(gradeOnly, /role="tooltip"[^>]*>2\.5<\/span>/);
  const failedOnly = renderToStaticMarkup(React.createElement(GradeValue, { percentage: null, grade: 5.0 }, '5.0'));
  assert.match(failedOnly, />Failed<span/);
  assert.match(failedOnly, /role="tooltip"[^>]*>5\.0<\/span>/);
  assert.equal(renderToStaticMarkup(React.createElement(GradeValue, { percentage: null }, 'Pending')), 'Pending');
});

test('GradeValue tooltip shows the saved grade instead of recomputing it', () => {
  const html = renderToStaticMarkup(React.createElement(GradeValue, { percentage: 81, grade: 2.5 }, '2.5'));
  assert.match(html, />2\.5<span/);
  assert.match(html, /81 \u2192 2\.5/);
  assert.doesNotMatch(html, /81\.00|81%/);
});

test('GradeValue steps: a below-75 Midterm is Failed (5.0) and a half percent rounds up to 3.0', () => {
  const low = renderToStaticMarkup(React.createElement(GradeValue, { percentage: 70, period: 'Midterm' }, '5.0'));
  assert.match(low, />Failed<span/);
  assert.match(low, /70 \u2192 5\.0/);
  assert.doesNotMatch(low, /70%/);
  const half = renderToStaticMarkup(React.createElement(GradeValue, { percentage: 74.5 }, '3.0'));
  assert.match(half, />3\.0<span/);
  assert.match(half, /74\.50 \u2192 75 \u2192 3\.0/);
  assert.doesNotMatch(half, /74\.50%|75%/);
});

test('GradeValue lecture-only hover shows plain rating numbers with weight percentages', () => {
  const lecture = { midterm: 84, final: 92, midtermShare: 30, finalShare: 70 };
  const html = renderToStaticMarkup(React.createElement(GradeValue, { percentage: 90, grade: 1.9, lecture }, '1.9'));
  assert.match(html, />1\.9<span/);
  assert.match(html, /84 \u00d7 30% \+ 92 \u00d7 70% = 89\.6 \u2192 90 \u2192 1\.9/);
  assert.match(renderToStaticMarkup(React.createElement(GradeValue, { percentage: 84, raw: 83.77 }, '2.5')), /83\.77 \u2192 84 \u2192 2\.5/);
  const wholeHtml = renderToStaticMarkup(React.createElement(GradeValue, { percentage: 90, grade: 1.9, lecture: { midterm: 90, final: 90, midtermShare: 30, finalShare: 70 } }, '1.9'));
  assert.match(wholeHtml, />1\.9<span/);
  assert.match(wholeHtml, /90 \u00d7 30% \+ 90 \u00d7 70% = 90 \u2192 1\.9/);
});

test('lectureHoverSteps reads the saved breakdown and needs every number', () => {
  const comps = { periods: { midterm: { percentage: 84 }, final: { percentage: 92 } }, termRatio: { midterm: 30, final: 70 } };
  assert.deepEqual(lectureHoverSteps(comps), { midterm: 84, final: 92, midtermShare: 30, finalShare: 70 });
  assert.equal(lectureHoverSteps({ periods: comps.periods }), null);
  assert.deepEqual(lectureHoverSteps({ periods: comps.periods }, { midterm: 30, final: 70 }), { midterm: 84, final: 92, midtermShare: 30, finalShare: 70 });
});
