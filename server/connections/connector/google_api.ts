import type { DisabledGoogleApi } from '../../shared/connections.ts';
import { service_catalog } from '../catalog/index.ts';

/** Keep only a Google API overview and its project. Never pass on the rest of the response. */
export function disabled_google_api(
  service: string,
  message: string,
): DisabledGoogleApi | undefined {
  const match =
    /([\w ()-]{1,80} API(?: v\d+)?) has not been used in project [\w-]+ before or it is disabled\.(?: Enable it by visiting (\S+))?/i.exec(
      message,
    );
  if (
    !match ||
    !service_catalog().services.some(
      (item) => item.service === service && item.ways.includes('google'),
    )
  )
    return;
  const address =
    /^https:\/\/console\.(?:developers|cloud)\.google\.com\/apis\/api\/[a-z0-9-]+\.googleapis\.com\/overview\?project=[\w-]+$/.test(
      match[2] ?? '',
    )
      ? match[2]!
      : null;
  return { name: match[1]!.trim(), address };
}
