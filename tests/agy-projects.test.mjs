import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assignAgyConversationProject, findAgyProject } from '../agy-projects.ts';

const SOURCE = '11111111-2222-4333-8444-555555555555';
const OTHER = '99999999-8888-4777-8666-555555555555';
const NEW = '12345678-1234-4234-8234-123456789abc';

function lenField(fieldNumber, text) {
  const tag = fieldNumber * 8 + 2;
  return Buffer.concat([Buffer.from(tag < 128 ? [tag] : [tag % 128 + 128, tag >> 7]), Buffer.from([text.length]), Buffer.from(text)]);
}

function projectStore(t) {
  const root = mkdtempSync(join(tmpdir(), 'agy-projects-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const gemini = join(root, 'gemini');
  const projects = join(gemini, 'config', 'projects');
  const folder = name => {
    const path = join(root, name);
    mkdirSync(path, { recursive: true });
    return path;
  };
  const save = (id, resource) => {
    mkdirSync(projects, { recursive: true });
    writeFileSync(join(projects, `${id}.json`), JSON.stringify({ id, projectResources: { resources: [resource] } }));
  };
  return { root, gemini, projects, folder, save };
}

test('findAgyProject matches existing projects by exact folder or gitFolder and never creates project files', t => {
  const { gemini, projects, folder, save } = projectStore(t);
  const outer = folder('outer');
  const inner = folder('outer/inner app');
  assert.equal(findAgyProject(gemini, outer), undefined);
  assert.equal(existsSync(projects), false, 'must not create config/projects when none exists');

  save('project-outer', { folderUri: pathToFileURL(outer).href });
  assert.equal(findAgyProject(gemini, outer), 'project-outer');
  assert.equal(findAgyProject(gemini, inner), undefined, 'nested folder must not match parent project or create a new project');
  assert.deepEqual(readdirSync(projects), ['project-outer.json']);

  save('project-git', { gitFolder: { folderUri: pathToFileURL(folder('git')).href } });
  assert.equal(findAgyProject(gemini, folder('git')), 'project-git');
});

test('findAgyProject matches readable projects past broken files and throws when errors prevent ruling out a match', t => {
  const { root, gemini, projects, folder, save } = projectStore(t);
  assert.equal(findAgyProject(gemini, join(root, 'missing')), undefined);

  const app = folder('app');
  save('project-app', { folderUri: pathToFileURL(app).href });
  writeFileSync(join(projects, 'broken.json'), '{');
  const logs = [];
  assert.equal(findAgyProject(gemini, app, line => logs.push(line)), 'project-app');
  assert.match(logs.join('\n'), /broken\.json/);
  assert.throws(
    () => findAgyProject(gemini, folder('other'), line => logs.push(line)),
    /broken\.json/,
    'unresolved lookup with a failed project file read must throw instead of returning default undefined',
  );
  assert.deepEqual(readdirSync(projects).sort(), ['broken.json', 'project-app.json']);

  // Non-ENOENT directory listing error (e.g. config/projects is a regular file -> ENOTDIR) must throw with path.
  const badGemini = join(root, 'bad-gemini');
  mkdirSync(join(badGemini, 'config'), { recursive: true });
  writeFileSync(join(badGemini, 'config', 'projects'), 'not-a-directory');
  assert.throws(
    () => findAgyProject(badGemini, app, line => logs.push(line)),
    err => /could not list Antigravity projects/i.test(String(err)) && String(err).includes(join(badGemini, 'config', 'projects')),
  );

  // A vanished file (or dangling symlink) in config/projects is skipped without failing lookup.
  if (process.platform !== 'win32') {
    const cleanGemini = join(root, 'dangling-gemini');
    const cleanProjects = join(cleanGemini, 'config', 'projects');
    mkdirSync(cleanProjects, { recursive: true });
    symlinkSync(join(cleanProjects, 'gone-target.json'), join(cleanProjects, 'dangling.json'));
    assert.equal(findAgyProject(cleanGemini, folder('unmatched')), undefined);
  }
});

test('findAgyProject compares real paths', { skip: process.platform === 'win32' }, t => {
  const { root, gemini, folder, save } = projectStore(t);
  save('project-app', { folderUri: pathToFileURL(folder('app')).href });
  symlinkSync(join(root, 'app'), join(root, 'alias'));
  assert.equal(findAgyProject(gemini, join(root, 'alias')), 'project-app');
});

test('assignAgyConversationProject replaces only the project, stores the default project without one, and reports metadata it cannot update', t => {
  const app = mkdtempSync(join(tmpdir(), 'agy-project-'));
  t.after(() => rmSync(app, { recursive: true, force: true }));
  mkdirSync(join(app, 'conversations'));
  const seed = (id, blob) => {
    const db = new DatabaseSync(join(app, 'conversations', `${id}.db`));
    db.exec('CREATE TABLE trajectory_metadata_blob (id text DEFAULT "main", data blob, PRIMARY KEY (id))');
    db.prepare('INSERT INTO trajectory_metadata_blob (id, data) VALUES (?, ?)').run('main', blob);
    db.close();
  };
  const stored = id => {
    const db = new DatabaseSync(join(app, 'conversations', `${id}.db`));
    try {
      return Buffer.from(db.prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get().data);
    } finally {
      db.close();
    }
  };
  const workspace = lenField(7, 'file:///w');
  seed(SOURCE, workspace);
  assert.equal(assignAgyConversationProject(app, SOURCE, 'project-a', DatabaseSync), true);
  assert.deepEqual(stored(SOURCE), Buffer.concat([workspace, lenField(18, 'project-a')]));
  assert.equal(assignAgyConversationProject(app, SOURCE, 'project-b', DatabaseSync), true);
  assert.deepEqual(stored(SOURCE), Buffer.concat([workspace, lenField(18, 'project-b')]));

  assert.equal(assignAgyConversationProject(app, SOURCE, undefined, DatabaseSync), true);
  assert.deepEqual(stored(SOURCE), Buffer.concat([workspace, lenField(18, 'default-cli-project')]));

  assert.equal(assignAgyConversationProject(app, OTHER, 'project-a', DatabaseSync), false);
  seed(OTHER, workspace);
  assert.equal(assignAgyConversationProject(app, OTHER, undefined, DatabaseSync), true);
  assert.deepEqual(stored(OTHER), Buffer.concat([workspace, lenField(18, 'default-cli-project')]));
  seed(NEW, Buffer.from([0xff]));
  assert.throws(() => assignAgyConversationProject(app, NEW, 'project-a', DatabaseSync), /malformed/);
});
