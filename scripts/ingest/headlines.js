// Which headline tells the news. A story groups the news itself with the pieces written around it (the
// list of films to watch, the live page, the profile, the reactions): real coverage, but not the
// headline to lead with ("Las 10 películas imprescindibles de Clint Eastwood" for his death).

import { compileKeywords } from '../../web/lib/taxonomy.js';
import { normalize } from './text.js';

const SERVICE = compileKeywords([
  'a que hora es', 'a que hora juega', 'horario y donde ver', 'donde ver', 'donde verlas', 'donde verlos', 'como ver', 'en directo', 'ultima hora', 'minuto a minuto',
  'asi te hemos contado', 'asi hemos contado', 'fotos', 'en imagenes', 'galeria', 'how to watch', 'where to watch', 'live stream*',
  'live updates', 'as it happened', 'in pictures', 'photos', 'imprescindibles', 'reacciones a', 'todo lo que sabemos',
  'que se sabe', 'what we know', 'what to know',
]);
// Explainers, profiles and lists, by how the headline starts.
const AROUND = /^[¿"'«“‘]*(quien (es|era|fue)|que es|who (is|was)|(las|los|the)? ?\d+ (mejores|peliculas|claves|frases|libros|canciones|series|best|things|films|movies)|(las|los) (diez|cinco|tres|siete) (claves|mejores|frases|peliculas)|(las )?claves (de|del|para)|la fortuna de|analisis|analysis)(?![a-z0-9])/;

export const isService = (title) => {
  const t = normalize(title ?? '');
  return AROUND.test(t) || SERVICE.some((re) => re.test(t));
};
