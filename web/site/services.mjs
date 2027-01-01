/**
 * The services that a person can connect, as Markdown for the page "What you can connect". They come from
 * the catalog of the app, so the page is as new as the app. The page has a mark such as `{{all}}` where a part goes.
 */
import { readFileSync } from "node:fs";
import { service_is_shown } from "../../server/connections/catalog/shown.ts";

/** @typedef {import("../../server/shared/connections.ts").CatalogService} Service */
/** @type {{ categories: string[], services: Service[] }} */
const { categories, services } = JSON.parse(readFileSync(new URL("../../server/connections/catalog/services.json", import.meta.url), "utf8"));
const shown = services.filter(({ service }) => service !== "imessage" && service_is_shown(service, new Set()));

/** The pages say "more than 1,700 services". */
const PROMISED = 1700;
/** The best known services, by kind of work. The build fails if one leaves the catalog. */
const KNOWN = {
  "Mail": "gmail outlook zoho_mail generic_imap",
  "Calendar": "googlecalendar outlook_calendar",
  "Bookings": "calendly cal acuity_scheduling lodgify",
  "Chat and calls": "slack microsoft_teams whatsapp_personal whatsapp telegram discord zoom",
  "Files": "googledrive dropbox one_drive box",
  "Notes, tables": "notion airtable googledocs googlesheets excel",
  "Tasks": "asana trello clickup monday todoist",
  "Shops": "shopify woocommerce etsy ebay amazon_sp_api",
  "Money": "stripe paypal quickbooks xero wise square",
  "Customers": "hubspot salesforce zendesk intercom",
  "Marketing": "mailchimp klaviyo googleads google_analytics meta",
  "Social media": "instagram linkedin twitter youtube tiktok_business",
  "Code": "github gitlab linear jira sentry vercel supabase",
};
/** A category with more names than this shows where each letter starts. */
const MANY = 40;

const number = (/** @type {number} */ value) => value.toLocaleString("en-US");
const names = (/** @type {Service[]} */ list) => list.map(({ name }) => name).join(", ");
/** The app offers the first way of a service first. */
const by_way = (/** @type {string} */ way) => shown.filter(({ ways }) => ways[0] === way);

function known() {
  const rows = Object.entries(KNOWN).map(([kind, ids]) => `| ${kind} | ${names(ids.split(" ").map((id) => {
    const found = shown.find(({ service }) => service === id);
    if (!found) throw new Error(`web/site/services.mjs names ${id}, but the app does not show this service`);
    return found;
  }))} |`);
  return ["| Kind of work | Services |", "| --- | --- |", ...rows].join("\n");
}
function letter(/** @type {string} */ name) {
  const first = name.normalize("NFD")[0].toUpperCase();
  return /[A-Z]/.test(first) ? first : /\d/.test(first) ? "0–9" : "Other";
}
/** Each service stands one time, in its first category. A letter stays with its first name, and a dot with the name before it. */
function all() {
  const groups = [...categories, "Other"].map((category, at) => ({
    category, inside: shown.filter((service) => (service.categories[0] ?? categories.length) === at),
  }));
  return groups.filter(({ inside }) => inside.length).sort((a, b) => Number(a.category === "Other") - Number(b.category === "Other") || a.category.localeCompare(b.category, "en")).map(({ category, inside }) => {
    let last = "";
    const list = inside.map(({ name }) => {
      const now = letter(name), mark = inside.length > MANY && now !== last ? `**${now}**\u00a0` : "";
      last = now;
      return mark + name;
    });
    return `### ${category} (${inside.length})\n\n${list.join("\u00a0· ")}`;
  }).join("\n\n");
}

/** Puts the services in the places of a page that ask for them. */
export function with_services(/** @type {string} */ source) {
  return source.replace(/{{(\w+)}}/g, (mark, part) => {
    if (shown.length <= PROMISED) throw new Error(`The docs say "more than ${number(PROMISED)} services", but the app shows ${shown.length}`);
    if (part === "count") return number(shown.length);
    if (part === "known") return known();
    if (part === "all") return all();
    const [, wanted, way] = /^(names|count)_(sign_in|google|key|service_setup)$/.exec(part) ?? [];
    if (!way) throw new Error(`web/site/services.mjs does not know ${mark}`);
    return wanted === "names" ? names(by_way(way)) : number(by_way(way).length);
  });
}
