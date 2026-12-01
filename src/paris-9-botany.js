// Leaf arrangement, branching and summer palette for the genera in the municipal inventory.
const groups = [
  [
    "simple",
    0x829955,
    "Celtis Ulmus Zelkova Carpinus Ostrya Fagus Betula Alnus Amelanchier Aria Prunus Malus Pyrus Crataegus",
  ],
  [
    "lobed",
    0x84934a,
    "Platanus Quercus Acer Liquidambar Liriodendron Broussonetia Ficus Hibiscus",
  ],
  ["palmate", 0x739650, "Aesculus"],
  [
    "compound",
    0x91aa58,
    "Styphnolobium Sophora Gleditsia Robinia Albizia Fraxinus Pterocarya Sorbus Toona Koelreuteria Laburnum Phellodendron Gymnocladus Ailanthus",
  ],
  [
    "broad",
    0x77974d,
    "Tilia Cercis Magnolia Catalpa Parrotia Paulownia Clerodendrum Cercidiphyllum",
  ],
  [
    "narrow",
    0x759149,
    "Lagerstroemia Ligustrum Cornus Fontanesia Eriobotrya Cinnamomum Photinia Ilex Olea Populus",
  ],
  ["fan", 0x91a953, "Ginkgo"],
  ["needle", 0x546f50, "Pinus Taxus"],
];
export const leafKinds = groups.map((g) => g[0]);
const genera = new Map(
  groups.flatMap(([kind, color, names]) =>
    names.split(" ").map((n) => [n, { kind, color }]),
  ),
);
const assets = {
  Platanus: "plane-tree",
  Aesculus: "horse-chestnut",
  Acer: "sugar-maple",
  Betula: "silver-birch",
  Alnus: "grey-alder",
  Malus: "apple-tree",
  Ginkgo: "ginkgo-tree",
  Fagus: "european-beech",
  Olea: "olive-tree",
  Pinus: "scots-pine",
};
export function treeAppearance(tree, guide, survey) {
  const p = tree.properties,
    name = [p.genus, p.species].filter(Boolean).join(" ");
  const exact =
    guide[[name, p.cultivar].filter(Boolean).join(" ")] ?? guide[name];
  const entry = survey.trees?.[p.id],
    coords = tree.geometry.coordinates;
  const surveyed =
    entry?.[0] === p.h &&
    entry[1][0] === coords[0] &&
    entry[1][1] === coords[1];
  const profile = surveyed
    ? entry[2]
    : (survey.profiles?.[name] ?? survey.profiles?.[p.genus]);
  const shape = exact?.shape ?? "";
  const asset = assets[p.genus];
  return {
    genus: p.genus,
    shape,
    asset,
    profile,
    surveyed: Boolean(surveyed),
    ...(genera.get(p.genus) || { kind: "simple", color: 0x849755 }),
  };
}
