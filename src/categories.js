/**
 * Secciones del súper, en el orden aproximado de recorrido de una tienda
 * Tesco irlandesa. El cliente recibe esta misma lista desde /api/meta.
 */
export const CATEGORIES = [
  { id: 'fruta-verdura', label: 'Fruta y verdura', emoji: '🥦' },
  { id: 'panaderia', label: 'Panadería', emoji: '🍞' },
  { id: 'carne-pescado', label: 'Carne y pescado', emoji: '🥩' },
  { id: 'fiambres', label: 'Fiambres', emoji: '🥓' },
  { id: 'lacteos-huevos', label: 'Lácteos y huevos', emoji: '🥚' },
  { id: 'despensa', label: 'Despensa', emoji: '🥫' },
  { id: 'congelados', label: 'Congelados', emoji: '🧊' },
  { id: 'bebidas', label: 'Bebidas', emoji: '🥤' },
  { id: 'limpieza', label: 'Limpieza', emoji: '🧽' },
  { id: 'higiene', label: 'Higiene', emoji: '🧴' },
  { id: 'otros', label: 'Otros', emoji: '🛒' },
];

const VALID = new Set(CATEGORIES.map((c) => c.id));
export const isValidCategory = (id) => VALID.has(id);

// Heurística simple por palabras clave (ES + EN, porque la etiqueta en Tesco IE va en inglés).
const KEYWORDS = [
  // Excepciones que, si no, caerían en otra sección.
  ['despensa', /tomate frito|tomate triturado|atun|tuna|pimientos asados|crema de calabaza/],
  ['fruta-verdura', /tomate|tomato|patata|potato|cebolla|onion|pimiento|pepper|lechuga|lettuce|rucula|rocket|espinaca|spinach|brocoli|broccoli|pepino|cucumber|aguacate|avocado|limon|lemon|mandarina|easy peeler|platano|banana|manzana|apple|kiwi|naranja|orange|pera|pear|zanahoria|carrot|champi|mushroom|boniato|sweet potato|esparrago|asparagus|ajo|garlic|salad/],
  ['panaderia', /pan |^pan$|bread|wrap|tortilla integral|bagel|baguette|brennans|ryvita|wasa|crispbread|tortita/],
  ['lacteos-huevos', /huevo|egg|leche|milk|yogur|yogurt|queso|cheese|mozzarella|cottage|requeson|mantequilla|butter|nata|cream/],
  ['fiambres', /loncha|slices|turkey slice|jamon|ham|lomo embuchado|fiambre|chorizo|salami/],
  ['carne-pescado', /pollo|chicken|ternera|beef|cerdo|pork|salmon|atun fresco|merluza|cod|pescado|fish|carne picada|mince|filete|fillet/],
  ['congelados', /congelad|frozen|guisante|peas/],
  ['bebidas', /agua|water|zumo|juice|cerveza|beer|vino|wine|cafe|coffee|te |tea/],
  ['limpieza', /detergente|lejia|bleach|fairy|lavavajillas|bayeta|papel de cocina|kitchen roll|bin bag|bolsas de basura/],
  ['higiene', /champu|shampoo|gel|pasta de dientes|toothpaste|desodorante|deodorant|papel higienico|toilet roll/],
  ['despensa', /aceite|oil|arroz|rice|pasta|macarron|lenteja|lentil|atun|tuna|sal |salt|azucar|sugar|especia|spice|sazonador|seasoning|mostaza|mustard|ketchup|tomate frito|avena|oat|miel|honey|crema de cacahuete|peanut|caldo|stock|harina|flour/],
];

/** Devuelve la categoría sugerida para un nombre ya normalizado (ver nameKey). */
export function guessCategory(key) {
  for (const [cat, re] of KEYWORDS) if (re.test(key)) return cat;
  return 'otros';
}
