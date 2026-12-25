// Links to a part of the Get Involved page that is not on it any more (get-involved.html#volunteer, #partner, #alumni,
// #programs: menus, footer, page buttons and texts edited in Studio) go where the visitor can act instead: the contact form
// with that topic chosen, or the open calls. If the page gets a section with that id again, its links are left alone.
const TOPIC = { volunteer: 'Volunteering', partner: 'Partnership', alumni: 'Alumni club' };
const LINK = /(\shref=")(?:\.?\/)?get-involved(?:\.html)?#(volunteer|partner|alumni|programs)"/g;

/** `involved`: the Get Involved page's source; `file`: the page being built; `oppsHref`: the open calls page. */
export function involvedLinks(html, { involved, file, oppsHref }) {
  return html.replace(LINK, (whole, pre, id) => {
    if (new RegExp(`\\sid="${id}"`).test(involved)) return whole;
    if (TOPIC[id]) return `${pre}contact.html?topic=${encodeURIComponent(TOPIC[id])}#message"`;
    // the open calls page's own "See other opportunities" must not lead back to itself
    return `${pre}${file === oppsHref || oppsHref.startsWith('get-involved') ? 'get-involved.html' : oppsHref}"`;
  });
}
