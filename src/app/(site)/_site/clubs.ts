/**
 * Clubs that use MyTeam7 (from the owner's admin list, 21.12.2026; test accounts left out).
 * Logos come from the clubs' own uploaded logos. Towns confirmed by the owner. city: null = town not known,
 * so the club is listed but not drawn on the map.
 */
export type Club = {
  slug: string;
  name: string;
  sport: string;
  city: string | null;
  /** Map point the club is shown under: nearby towns share one point so the points do not overlap. */
  area?: string;
  lon?: number;
  lat?: number;
};

export const CLUBS: Club[] = [
  { slug: "lokomotiv", name: "ДЮШ „Локомотив“ Пловдив", sport: "Футбол", city: "Пловдив", area: "Пловдив", lon: 24.745, lat: 42.136 },
  { slug: "vihar", name: "ДФК „Вихър“ Войводиново", sport: "Футбол", city: "Войводиново", area: "Пловдив", lon: 24.799, lat: 42.204 },
  { slug: "asenovets", name: "ДЮШ ФК „Асеновец“", sport: "Футбол", city: "Асеновград", area: "Пловдив", lon: 24.874, lat: 42.01 },
  { slug: "marek", name: "ДЮШ „Марек“", sport: "Футбол", city: "Дупница", lon: 23.117, lat: 42.265 },
  { slug: "strumska", name: "ФК „Струмска слава“", sport: "Футбол", city: "Радомир", lon: 22.962, lat: 42.545 },
  { slug: "kostinbrod", name: "ОФК Костинброд", sport: "Футбол", city: "Костинброд", area: "София", lon: 23.214, lat: 42.816 },
  { slug: "dimitrovgrad", name: "ФК „Димитровград“", sport: "Футбол", city: "Димитровград", area: "Хасково", lon: 25.594, lat: 42.059 },
  { slug: "aksakovo", name: "ФК „Аксаково“", sport: "Футбол", city: "Аксаково", lon: 27.818, lat: 43.256 },
  { slug: "akademika", name: "ДФК „Академика“", sport: "Футбол", city: "София", area: "София", lon: 23.322, lat: 42.698 },
  { slug: "stoev", name: "Футболна академия „Стойчо Стоев“", sport: "Футбол", city: "София", area: "София", lon: 23.322, lat: 42.698 },
  { slug: "volley", name: "Волейболна академия „Стойчев – Казийски“", sport: "Волейбол", city: "София", area: "София", lon: 23.322, lat: 42.698 },
  { slug: "trud", name: "Хандбален клуб „Труд“", sport: "Хандбал", city: "Труд", area: "Пловдив", lon: 24.73, lat: 42.233 },
  { slug: "badminton", name: "Бадминтон клуб Хасково", sport: "Бадминтон", city: "Хасково", area: "Хасково", lon: 25.555, lat: 41.934 },
  { slug: "perun", name: "Плувен клуб „Перун“", sport: "Плуване", city: "Разлог", lon: 23.468, lat: 41.886 },
  { slug: "zvezdite", name: "Атлетически клуб „Звездите“", sport: "Лека атлетика", city: "Петрич", lon: 23.207, lat: 41.398 },
  { slug: "taekwondo", name: "Таекуондо клуб „Сунг-Ри“", sport: "Таекуондо", city: "Ботевград", area: "София", lon: 23.791, lat: 42.907 },
  { slug: "chondzhi", name: "Спортна зала „Чон-Джи“", sport: "Таекуондо", city: "София", area: "София", lon: 23.322, lat: 42.698 },
  { slug: "hikari", name: "„Хикари Хомбу“", sport: "Бойни изкуства", city: "София", area: "София", lon: 23.322, lat: 42.698 },
  { slug: "feniks", name: "КНТ „Феникс“", sport: "Народни танци", city: "Търговище", lon: 26.572, lat: 43.251 },
  { slug: "feeria", name: "Дамски фитнес „Феерия“", sport: "Фитнес", city: "София", area: "София", lon: 23.322, lat: 42.698 },
];

export const CLUB_SPORTS = [...new Set(CLUBS.map((club) => club.sport))];
export const CLUB_CITIES = [...new Set(CLUBS.flatMap((club) => (club.city ? [club.city] : [])))];
