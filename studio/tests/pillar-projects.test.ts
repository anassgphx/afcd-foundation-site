// A project linked to several pillars is listed under each of them: in the Projects menu and in the Projects page filter.
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { projectsOf } from '../../lib/pillar-projects.mjs';

const REPO = resolve(import.meta.dirname, '../..');

describe('projects by pillar', () => {
  it('lists a project under every linked pillar, and under its main pillar when it has no list', () => {
    const list = [{ name: 'A', pillar: 'x', pillars: ['x', 'y'] }, { name: 'B', pillar: 'y' }, { name: 'C', pillar: 'x', pillars: [] }];
    expect(projectsOf(list, 'x').map((p) => p.name)).toEqual(['A', 'C']);
    expect(projectsOf(list, 'y').map((p) => p.name)).toEqual(['A', 'B']);
    expect(projectsOf(list, 'z')).toEqual([]);
  });

  it('is used by the build and gives each card every pillar', () => {
    expect(readFileSync(join(REPO, 'build.mjs'), 'utf8')).not.toMatch(/x\.pillar === /);
    const dir = mkdtempSync(join(tmpdir(), 'pillars-'));
    try {
      const data = JSON.parse(readFileSync(join(REPO, 'src/data/projects.json'), 'utf8'));
      data.projects[0] = { ...data.projects[0], pillar: 'youth-empowerment', pillars: ['youth-empowerment', 'women-empowerment'] };
      writeFileSync(join(dir, 'projects-test.json'), JSON.stringify(data));
      execFileSync('python3', ['-I', 'src/content.py'], { cwd: REPO, env: { ...process.env, STUDIO_PROJECTS_JSON: join(dir, 'projects-test.json'), STUDIO_OUT: dir }, stdio: 'pipe' });
      expect(readFileSync(join(dir, 'projects.html'), 'utf8')).toContain('data-pillar="youth-empowerment" data-pillars="youth-empowerment women-empowerment"');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
