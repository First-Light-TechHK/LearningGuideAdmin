import JSZip from 'jszip';
import {
  inspectCourseware,
  validateCoursewareInputs,
} from './courseware-package';

describe('interactive courseware upload', () => {
  it('keeps ordinary HTML usable as display-only courseware', async () => {
    const item = await inspectCourseware(
      'plain.html',
      Buffer.from('<!doctype html><p>Experiment</p>'),
    );
    expect(item.manifest).toMatchObject({
      title: 'plain',
      entry: 'index.html',
      protocol: 0,
    });
  });

  it('extracts an embedded manifest and validates its numeric ranges', async () => {
    const html = Buffer.from(
      `<!doctype html><script id="courseware-manifest" type="application/json">${JSON.stringify(
        {
          protocol: 1,
          title: 'Sharks and tuna',
          entry: 'index.html',
          inputs: {
            initialSharks: {
              type: 'number',
              min: 5,
              max: 90,
              integer: true,
              default: 30,
              label: 'Initial sharks',
              meaning: 'Shark population at time zero',
            },
          },
        },
      )}</script>`,
    );
    const { manifest } = await inspectCourseware('ST-Slider.html', html);
    expect(manifest.protocol).toBe(1);
    expect(manifest.inputs.initialSharks.default).toBe(30);
    expect(validateCoursewareInputs(manifest, { initialSharks: 60 })).toEqual({
      initialSharks: 60,
    });
    expect(() =>
      validateCoursewareInputs(manifest, { initialSharks: 91 }),
    ).toThrow('Invalid input');
    expect(() =>
      validateCoursewareInputs(manifest, { initialSharks: 30.5 }),
    ).toThrow('Invalid input');
  });

  it('loads a ZIP with a nested entry and an accompanying script', async () => {
    const zip = new JSZip();
    zip.file(
      'manifest.json',
      JSON.stringify({ entry: 'app/index.html', title: 'Experiment' }),
    );
    zip.file(
      'app/index.html',
      '<!doctype html><script src="chart.js"></script>',
    );
    zip.file('app/chart.js', 'document.title = "Chart";');
    const item = await inspectCourseware(
      'experiment.zip',
      await zip.generateAsync({ type: 'nodebuffer' }),
    );
    expect([...item.contents.keys()]).toEqual([
      'app/index.html',
      'app/chart.js',
    ]);
  });

  it('rejects a ZIP whose manifest references a file outside the package', async () => {
    const zip = new JSZip();
    zip.file(
      'manifest.json',
      JSON.stringify({ entry: '../index.html', title: 'Experiment' }),
    );
    zip.file('index.html', '<!doctype html><p>Experiment</p>');
    await expect(
      inspectCourseware(
        'invalid.zip',
        await zip.generateAsync({ type: 'nodebuffer' }),
      ),
    ).rejects.toThrow('HTML entry');
  });
});
