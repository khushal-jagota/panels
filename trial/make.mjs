import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { checkFiles, publish } from '../scripts/linux-release.mjs';
const temp = process.env.RUNNER_TEMP;
const site = temp + '/feed/2';
// The Mac release stays first in the list and has the higher number.
const releases = [{ tag_name: 'desktop-v0.0.9', draft: false, prerelease: false }];
for (const n of [1, 2]) {
  const version = '0.0.' + n;
  const out = n === 1 ? temp + '/packages' : temp + '/built';
  execFileSync(process.execPath, ['desktop/scripts/build_linux.mjs', version, out], { stdio: 'inherit' });
  const files = temp + '/release-' + n;
  mkdirSync(files);
  copyFileSync(out + '/regular-staff_' + version + '-1_amd64.deb', files + '/Regular-Staff.deb');
  copyFileSync(out + '/regular-staff-' + version + '-1.x86_64.rpm', files + '/Regular-Staff.rpm');
  for (const name of ['regular-staff.tar.gz', 'latest-linux.yml']) copyFileSync(out + '/' + name, files + '/' + name);
  checkFiles(files, version);
  const folder = site + '/download/linux-v' + version;
  mkdirSync(folder, { recursive: true });
  const names = [];
  let release;
  await publish(files, version, process.env.GITHUB_SHA, async (url, { method, body }) => {
    if (url.endsWith('/releases')) {
      release = { prerelease: false, ...JSON.parse(body) };
      return Response.json({ ...release, id: n });
    }
    if (method === 'POST') {
      const name = new URL(url).searchParams.get('name');
      writeFileSync(folder + '/' + name, body);
      return Response.json({ id: names.push(name), name });
    }
    if (method === 'PATCH') {
      Object.assign(release, JSON.parse(body));
      releases.splice(1, 0, release);
      return Response.json(release);
    }
    return new Response(readFileSync(folder + '/' + names[Number(url.split('/').pop()) - 1]));
  });
}
writeFileSync(site + '/releases', JSON.stringify(releases.map(release => ({
  ...release, html_url: 'https://github.com/regularstaff/regular-staff/releases/tag/' + release.tag_name,
}))));
