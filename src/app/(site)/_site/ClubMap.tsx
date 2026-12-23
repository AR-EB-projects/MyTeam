"use client";

import Image from "next/image";
import { useState } from "react";
import { BG_MAP, project } from "./bgMap";
import { CLUBS, type Club } from "./clubs";

type Point = { area: string; x: number; y: number; clubs: Club[] };

/** One point per area. It sits on the town the area is named after, or on its first club. */
const POINTS: Point[] = Object.values(
  CLUBS.reduce<Record<string, Point>>((all, club) => {
    if (!club.city || club.lon === undefined || club.lat === undefined) return all;
    const area = club.area ?? club.city;
    const [x, y] = project(club.lon, club.lat);
    if (!all[area]) all[area] = { area, x, y, clubs: [] };
    if (club.city === area) Object.assign(all[area], { x, y });
    all[area].clubs.push(club);
    return all;
  }, {}),
).sort((a, b) => b.clubs.length - a.clubs.length);

/**
 * Map of Bulgaria with a point for each area that has clubs. The buttons under the map choose the area
 * (they work for touch, keyboard and screen readers); on a computer, pointing at a point does the same.
 */
export function ClubMap() {
  const [active, setActive] = useState(POINTS[0]?.area ?? "");
  const current = POINTS.find((point) => point.area === active);

  return (
    <div className="s-map">
      <div>
        <div className="s-map-canvas">
          <svg viewBox={`0 0 ${BG_MAP.width} ${BG_MAP.height}`} aria-hidden="true">
            <defs>
              <linearGradient id="s-map-fill" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stopColor="#12301a" />
                <stop offset="1" stopColor="#0b1520" />
              </linearGradient>
            </defs>
            <path d={BG_MAP.path} fill="url(#s-map-fill)" stroke="rgba(57,255,20,.55)" strokeWidth="2.5" strokeLinejoin="round" />
          </svg>
          {POINTS.map((point) => (
            <span
              key={point.area}
              aria-hidden="true"
              className={`s-map-dot${point.area === active ? " is-active" : ""}`}
              style={{ left: `${(point.x / BG_MAP.width) * 100}%`, top: `${(point.y / BG_MAP.height) * 100}%` }}
              onMouseEnter={() => setActive(point.area)}
              onClick={() => setActive(point.area)}
            >
              <span className="s-map-pin">{point.clubs.length > 1 ? point.clubs.length : ""}</span>
              <span className="s-map-label">{point.area}</span>
            </span>
          ))}
        </div>
        <div className="s-map-areas" role="group" aria-label="Изберете град">
          {POINTS.map((point) => (
            <button key={point.area} type="button" aria-pressed={point.area === active} onClick={() => setActive(point.area)}>
              {point.area} <span aria-hidden="true">{point.clubs.length}</span>
            </button>
          ))}
        </div>
      </div>
      {current && (
        <div className="s-map-card" aria-live="polite">
          <p className="s-map-city">{current.area}</p>
          <ul>
            {current.clubs.map((club) => (
              <li key={club.slug}>
                <Image src={`/site/clubs/${club.slug}.png`} alt="" width={48} height={48} />
                <span><b>{club.name}</b><small>{club.sport}{club.city !== current.area ? ` · ${club.city}` : ""}</small></span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
