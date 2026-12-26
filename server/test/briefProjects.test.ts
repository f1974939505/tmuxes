import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Target } from '../src/targets.js';
import type { SessionInfo } from '../src/tmux/formats.js';
import { groupSessions, sessionProjects } from '../src/briefing/projects.js';

const { run, folders } = vi.hoisted(() => ({ run: vi.fn(), folders: vi.fn() }));
vi.mock('../src/targetCommand.js', () => ({ runTargetCommand: run }));
vi.mock('../src/foldersStore.js', () => ({ readFolders: folders }));

const local: Target = { id:'local', label:'Local', kind:'local' };
const wsl: Target = { id:'wsl-one', label:'Ubuntu', kind:'wsl', distro:'Ubuntu' };
function sessions(): SessionInfo[] {
  return ['a', 'b', 'c', 'd'].map((name,i) => ({
    name, created:101+i, identity:'42:$'+i, attached:false, windows:1, lastActivity:1,
  }));
}
const paths = [
  '42:$3|104|/other/different',
  '42:$2|103|/another/shared | 课题',
  '42:$1|102|/work/shared | 课题',
  '42:$0|101|/work/shared | 课题',
].join('\n');
const sidebar = {
  folders:[{id:'root',name:'Group',parentId:null},{id:'x',name:'Exact 名称',parentId:'root'},
    {id:'y',name:'Exact 名称',parentId:null}],
  assign:{a:'x',b:'y',c:'stale',d:'x'},
};

beforeEach(() => { run.mockReset(); folders.mockReset(); });

describe('project membership', () => {
  it('groups sessions by direct folder, keeping equal folder names separate and ignoring stale assignments', () => {
    const result = groupSessions(local,sessions(),{folders:sidebar,paths});
    const picked = result.get('a')!;
    expect(picked).toMatchObject({projectName:'Exact 名称', projectKind:'folder'});
    expect(picked.projectId).toMatch(/^[a-f0-9]{64}$/);
    expect(picked).toEqual(result.get('d'));
    expect(picked.projectId).not.toBe(result.get('b')!.projectId);
    expect(result.get('c')).toMatchObject({projectName:'shared | 课题', projectKind:'directory'});
    const renamed = { ...sidebar, folders:[{id:'x',name:'New Name',parentId:null}] };
    const updated = groupSessions(local,sessions(),{folders:renamed,paths}).get('a')!;
    expect(updated.projectName).toBe('New Name');
    expect(updated.projectId).toBe(picked.projectId);
    expect(groupSessions(wsl,sessions(),{folders:sidebar,paths}).get('a')!.projectId).not.toBe(picked.projectId);
  });

  it('uses full paths and destination for identity, returning only the basename', () => {
    const result = groupSessions(local,sessions(),{paths});
    expect(result.get('a')).toEqual(result.get('b'));
    expect(result.get('a')!.projectName).toBe(result.get('c')!.projectName);
    expect(result.get('a')!.projectId).not.toBe(result.get('c')!.projectId);
    expect(groupSessions(wsl,sessions(),{paths}).get('a')!.projectId).not.toBe(result.get('a')!.projectId);
    expect(JSON.stringify([...result])).not.toContain('/work/');
  });

  it('isolates sessions on missing or stale cwd information and shares a bounded WSL read per snapshot', async () => {
    const list = sessions();
    run.mockResolvedValueOnce({ code:0, stdout:'\nTMUXES_PROJECT_PATHS\n42:$0|201|/wrong\n42:$1|102|/right' });
    const [result] = await Promise.all(Array.from({ length:5 },() => sessionProjects(wsl,list)));
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][1]({}).file).toBe('wsl.exe');
    expect(run.mock.calls[0][2]).toMatchObject({priority:'bulk',memoryOnly:true,maxBytes:expect.any(Number)});
    expect(result.get('a')).toMatchObject({projectKind:'session',projectName:'a'});
    expect(result.get('b')!.projectName).toBe('right');
    expect(result.get('c')!.projectId).not.toBe(result.get('d')!.projectId);
    run.mockResolvedValueOnce({ code:0, stdout:'\nTMUXES_PROJECT_PATHS\n' + paths });
    expect((await sessionProjects(wsl,sessions())).get('a')!.projectName).toBe('shared | 课题');
    expect(run).toHaveBeenCalledTimes(2);
    run.mockRejectedValueOnce(new Error('simulated command failure'));
    expect((await sessionProjects(wsl,sessions())).get('a')!.projectKind).toBe('session');
  });

  it('reuses Windows sidebar folders without polling a shell or assuming its last directory', async () => {
    folders.mockResolvedValueOnce(sidebar);
    const result = await sessionProjects({id:'winlocal',kind:'winlocal',label:'Windows'}, sessions());
    expect(result.get('a')).toEqual(result.get('d'));
    expect(result.get('c')!.projectKind).toBe('session');
    expect(run).not.toHaveBeenCalled();
  });
});
