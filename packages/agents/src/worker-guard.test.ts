import { describe, expect, it } from "vitest";
import { checkReadOnlyCommand, checkWorkerCommand } from "./command-guard.js";

// Shell syntax and ordinary local git are never refused.
const ALLOWED = [
  "git add a.ts b.ts",
  "git commit -m 'x (work-wolfpack-abc)' -- a.ts",
  "git commit --fixup abc123 -- a.ts",
  "git status --short",
  "git log --oneline main..HEAD",
  "git merge-base HEAD wolf/howler",
  "git log --grep=push",
  "GIT_SEQUENCE_EDITOR=: git rebase -i --autosquash abc123",
  "git rebase --continue",
  "git rebase wolf/howler",
  "git checkout other",
  "git stash",
  "git stash push -m x",
  "git stash list",
  "git stash show -p",
  "git stash apply",
  "git worktree list",
  "git -C packages/x status",
  "git branch newbranch",
  "git branch",
  "git tag",
  "git tag -l",
  "git reset --hard",
  "git checkout -- a.ts",
  'git commit -m "avoid push"',
  'git commit -m "fix merge"',
  "git log -S merge",
  "cat .wolfpack/commands.yaml",
  "git add .wolfpack/commands.yaml",
  "cat > t.ts <<'EOF'\nserver.listen(3230)\nEOF",
  "rm -rf $PWD/build",
  `rm -rf ${process.cwd()}/build`,
  "git config --get user.name; echo --global",
  "git config user.name",
  "git config --get-regexp alias",
  "git config --show-origin -l",
  "rm -f dist/x",
  "rm /tmp/x",
  "cat scripts/test.sh",
  "git add scripts/test.sh",
  "git branch -r",
  "git remote -v",
  "cat > a.ts <<'EOF'\nconst x = `$(echo hi)`;\nEOF",
  "for f in a b; do echo $f; done",
  "for f in tests/*.test.ts; do wolfpack run test -- run $f; done",
  "echo $(date) `date`",
  "(cd sub && ls)",
  "source ./env.sh",
  "env -S 'echo hi'",
  "bash <<EOF\necho hi\nEOF",
  "echo hi | sh",
  "rm -rf build dist/x",
  "rm -rf /tmp/scratch",
  "echo 'see 3230 docs'",
  "echo gh_token; ssh_config=1 ls",
];

const QUEUE_ALLOWED = [
  "pnpm typecheck", "pnpm build", "pnpm run build", "pnpm test:live", "turbo run build", "turbo run typecheck --filter=@wolfpack/cli",
  "node scripts/turbo.mjs run build --filter=@wolfpack/cli --filter=@wolfpack/agents",
  "node packages/cli/dist/bin/wolfpack.js run test -- run packages/agents/src/a.test.ts", "wolfpack run test -- related a.ts",
  "node packages/devtools/dist/bin.js test run a.test.ts", "grep -rn 'pnpm test' docs", "cat vitest.config.ts", "ls packages/x/test", "grep -n vitest package.json",
];
const QUEUE_BLOCKED = [
  "pnpm test", "pnpm -r test", "pnpm run test", "npm test", "npm run test", "pnpm --filter @wolfpack/cli test", "cd x && pnpm test",
  "npx vitest", "vitest run a.ts", "pnpm vitest", "pnpm exec vitest run", "./node_modules/.bin/vitest",
  "node --test a.test.js", "node --test-only x", "turbo run test", "npx turbo run test --filter=x", "node scripts/turbo.mjs run test",
];

const BLOCKED = [
  "git push", "git push origin HEAD", "git -C /w/x push", "git merge main", "git fetch", "git pull --rebase",
  "git commit --amend", "git commit -m x --amend", "git rebase -i abc", "git rebase --onto a b", "git rebase -x 'git push' main",
  "git remote add o u", "git remote set-url o u", "git config --global user.name x", "git worktree add ../x", "git worktree remove ../x",
  "gh pr create", "/usr/local/bin/gh pr merge 1", "echo x | gh api repos/x/y", "(gh pr list)",
  "ls ~/.wolfpack", "cat /Users/a/.wolfpack/x", "ls $HOME/.wolfpack", "cp x ~/Library/LaunchAgents/y.plist", "launchctl list",
  "ssh host ls", "scp a host:b", "sudo ls", "ssh", "echo x; ssh",
  "kill $(lsof -ti :3230)", "kill $(lsof -ti:3230)", "PORT=3230 pnpm dev", "PORT=3230 node server.js", "next dev --port 3230",
  "rm -rf /", "rm -rf ~/x", "rm -rf ../other", "rm -fr /Users/a/Code", "rm -rf $HOME/x",
  // shared refs
  "git branch -D x", "git branch --delete x", "git branch -m a b", "git branch -f a b", "git update-ref -d refs/heads/x",
  "git filter-branch x", "git filter-repo", "git replace a b", "git symbolic-ref HEAD x", "git gc", "git prune", "git reflog expire --all",
  "git tag -d v1", "git tag -f v1", "git tag -a v1 -m x", "git tag v1", "git checkout -B x", "git switch -C x", "git switch --force-create x",
  // escaping the worktree
  "git -C /w/feat-x status", "git -C ../x status", "git -C ~/x status", "git -C $X status", "git --git-dir=/x status", "git --work-tree ../x status",
  "GIT_DIR=/x git status", "export GIT_WORK_TREE=/x", "GIT_SSH_COMMAND=x git log", "GIT_CONFIG_COUNT=1 git log", "GIT_INDEX_FILE=/x git add a",
  "git stash drop", "git stash clear", "git stash pop", "git config user.name x", "git config --local core.hooksPath x", "git config --unset a.b", "git config alias.p push",
  "rm ~/x", "rm -f ../x", "rm /Users/a/f", "git --git-dir sub push", "git branch --set-upstream-to=o/x", "git branch -u o/x", "git branch --edit-description", "bash scripts/test.sh x", "./scripts/test.sh x", "sh scripts/test.sh",
  "git -c alias.p=push p", "git -c core.sshCommand=x log",
  // subcommand position
  "git --no-pager push", "/usr/bin/git push", "command git push", "xargs git push", "sh -c 'git push'",
  // console tests go through wolfpack run test
  "tsx --test a.test.ts", "scripts/test.sh x", ". scripts/test.sh", "npx tsx --test tests/a.test.ts",
  // hidden inside a heredoc or a substitution
  "cat <<EOF | sh\ngit push\nEOF", "echo $(git push)", "echo `gh pr list`", "bash -c 'git push'", "for i in 1 2; do git push; done",
];

describe("worker command guard", () => {
  it.each(QUEUE_ALLOWED)("allows %s", (c) => expect(checkWorkerCommand(c)).toBeNull());
  it.each(QUEUE_BLOCKED)("blocks a direct test run: %s", (c) => expect(checkWorkerCommand(c)).toMatch(/^Blocked by bash/));
  it("names the queue command for a direct test run", () => {
    expect(checkWorkerCommand("pnpm test")).toContain("node packages/cli/dist/bin/wolfpack.js run test -- run <files>");
  });
  it.each(ALLOWED)("allows %s", (c) => expect(checkWorkerCommand(c)).toBeNull());
  it.each(BLOCKED)("blocks %s", (c) => expect(checkWorkerCommand(c)).toMatch(/^Blocked by bash/));
  it("says what was blocked and what to do instead", () => {
    expect(checkWorkerCommand("git push")).toMatch(/git push.*not allowed here\. Instead: pushing and merging are done by the orchestrator; report the branch/);
  });
  it("allows an absolute path inside the given cwd", () => {
    expect(checkWorkerCommand("rm -f /w/feat-x/dist/a", "/w/feat-x")).toBeNull();
    expect(checkWorkerCommand("rm /w/other/a", "/w/feat-x")).toMatch(/^Blocked by bash/);
  });
  it("points a console test run at wolfpack run test -- run", () => {
    expect(checkWorkerCommand("tsx --test a.test.ts")).toMatch(/wolfpack run test -- run/);
  });
});

describe("read-only command guard", () => {
  it.each([
    "python3 -I - <<'EOF'\nprint(1)\nEOF",
    "cat <<EOF > /tmp/x.txt\nhi\nEOF",
    "for f in a b; do echo $f; done",
    "echo $(date)",
    "git log --oneline | head",
    "python3 - <<'E'\nopen('/tmp/x','w')\nE",
    "cat <<EOF > /tmp/x.txt\nhi\nEOF",
    "cat <<EOF\nhi\nEOF",
    "sqlite3 -readonly db <<E\nselect 1;\nE",
    "cat scripts/test.sh",
  ])("allows %s", (c) => expect(checkReadOnlyCommand(c)).toBeNull());
  it.each([
    "echo hi > f.txt", "rm -f x", "sed -i s/a/b/ f", "git stash", "git stash drop", "cat > i.txt <<EOF\nhi\nEOF",
    "git push", "gh pr list", "ssh host ls", "cat <<EOF | sh\ngit push\nEOF", "echo $(launchctl list)",
    "python3 - <<'E'\nopen('x','w')\nE", "bash <<'E'\nrm x\nE", "bash", "sh <<< 'ls'", "echo ls | bash",
    "node - <<'E'\nrequire('fs').writeFileSync('a','b')\nE",
    "python3 - <<'E'\nimport os\nos.system('rm x')\nE", "python3 - <<'E'\nimport subprocess\nE",
    "sqlite3 db <<E\ndelete from t;\nE", "psql <<E\ndrop table t;\nE", "osascript <<E\nx\nE", "awk <<E\nx\nE",
  ])("blocks %s", (c) => expect(checkReadOnlyCommand(c)).toMatch(/^Blocked by guarded_bash/));
  it("tells a read-only agent to write under /tmp only", () => {
    expect(checkReadOnlyCommand("python3 - <<'E'\nopen('x','w')\nE")).toBe(
      "Blocked by guarded_bash: this script writes or deletes files. A read-only agent writes under /tmp only (use open('/tmp/...')); report anything else to the orchestrator. Do not retry a variant of this command.",
    );
  });
  it("says which heredoc consumers are allowed", () => {
    expect(checkReadOnlyCommand("psql <<E\nx\nE")).toMatch(/cat.*python.*node.*perl.*ruby.*sqlite3 -readonly/);
  });
});
