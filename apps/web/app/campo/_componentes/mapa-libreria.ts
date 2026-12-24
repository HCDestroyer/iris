// MapLibre GL con su hoja de estilos en un solo trozo aparte: se pide al abrir el mapa, así la
// primera carga de /campo no crece. El service worker lo guarda con el resto del build.
import "maplibre-gl/dist/maplibre-gl.css";

export * from "maplibre-gl";
