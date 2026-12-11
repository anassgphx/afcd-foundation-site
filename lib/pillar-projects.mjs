// A project belongs to every pillar it is linked to in Studio ("pillars"); older data has only its main pillar ("pillar").
export const projectsOf = (projects, key) => projects.filter((p) => (p.pillars?.length ? p.pillars : [p.pillar]).includes(key));
