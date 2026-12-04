import fs from 'node:fs';
import { join } from 'node:path';
import { readPromptFile } from './prompt-files';

const aiDir = join('dist', 'src', 'ai');
const localFile = join(aiDir, 'prompts', 'welcome.yaml');

describe('readPromptFile', () => {
  afterEach(() => jest.restoreAllMocks());

  it('uses prompt assets beside the module when present', () => {
    const read = jest.spyOn(fs, 'readFileSync').mockReturnValueOnce('local');

    expect(readPromptFile('welcome.yaml', aiDir)).toBe('local');
    expect(read.mock.calls).toEqual([[localFile, 'utf8']]);
  });

  it('reads the Nest asset output when the module is emitted under dist/src', () => {
    const read = jest
      .spyOn(fs, 'readFileSync')
      .mockImplementationOnce(() => {
        throw Object.assign(new Error('missing asset'), { code: 'ENOENT' });
      })
      .mockReturnValueOnce('copied asset');

    expect(readPromptFile('welcome.yaml', aiDir)).toBe('copied asset');
    expect(read.mock.calls).toEqual([
      [localFile, 'utf8'],
      [join('dist', 'ai', 'prompts', 'welcome.yaml'), 'utf8'],
    ]);
  });

  it('surfaces read errors other than a missing file', () => {
    const denied = Object.assign(new Error('permission denied'), {
      code: 'EACCES',
    });
    const read = jest.spyOn(fs, 'readFileSync').mockImplementationOnce(() => {
      throw denied;
    });

    expect(() => readPromptFile('welcome.yaml', aiDir)).toThrow(denied);
    expect(read).toHaveBeenCalledWith(localFile, 'utf8');
    expect(read).not.toHaveBeenCalledWith(
      join('dist', 'ai', 'prompts', 'welcome.yaml'),
      'utf8',
    );
  });
});
