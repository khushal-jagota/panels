import '../../core/take_settings.ts';
import { publish_installation_files } from './installation_files.ts';
import { publication_text } from './publication_identity.ts';

const release_tag = publication_text(process.argv[2], 'release tag');
try {
  const written = await publish_installation_files({
    repository: publication_text(process.env.GITHUB_REPOSITORY, 'GITHUB_REPOSITORY'),
    release_tag,
    token: publication_text(process.env.GITHUB_TOKEN, 'GITHUB_TOKEN'),
    signal: AbortSignal.timeout(5 * 60 * 1000),
  });
  console.log(
    `Files for first installs written: ${written.join(', ') || 'none, newer ones exist'}`,
  );
} catch (error) {
  console.error(error);
  console.log(
    `::error title=Files for first installs are not complete::The release ${release_tag} is ` +
      'published and stands. First installs can still get an older release, or use the release ' +
      'list. Run this job again.',
  );
  process.exitCode = 1;
}
