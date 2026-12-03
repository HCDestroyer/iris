import type { Permiso } from "@/lib/menu";

/** Permisos de la salud del sistema y del almacenamiento (además, operar en todas las empresas). */
export const PERMISO_VER_SALUD = "sistema.ver_salud" as const satisfies Permiso;
export const PERMISO_VER_ALMACENAMIENTO = "sistema.ver_almacenamiento" as const satisfies Permiso;
export const PERMISO_RECALCULAR_ALMACENAMIENTO = "sistema.recalcular_almacenamiento" as const satisfies Permiso;
