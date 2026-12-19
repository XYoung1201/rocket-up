/** 物理常数（SI 单位）。地球参数取 WGS-84 / EGM2008 相应值。 */
export const MU_EARTH = 3.986004418e14; // m^3/s^2
export const R_EARTH = 6378137.0; // 赤道半径 m
export const F_EARTH = 1 / 298.257223563; // 扁率
export const E2_EARTH = F_EARTH * (2 - F_EARTH);
export const R_POLAR = R_EARTH * (1 - F_EARTH);
export const OMEGA_EARTH = 7.292115e-5; // rad/s
export const J2 = 1.08262668e-3;
export const J3 = -2.5326613e-6;
export const J4 = -1.6196215e-6;
export const G0 = 9.80665;
export const P0 = 101325;
export const R_AIR = 287.05287;
export const GAMMA_AIR = 1.4;

export const AU = 1.495978707e11;
export const MU_SUN = 1.32712440018e20;
export const MU_MOON = 4.9048695e12;
export const R_SUN = 6.957e8;
export const R_MOON = 1.7374e6;
export const SOLAR_FLUX_1AU = 1361; // W/m^2
export const C_LIGHT = 299792458;
export const P_SRP_1AU = SOLAR_FLUX_1AU / C_LIGHT; // ≈4.54e-6 N/m^2

export const SEC_PER_DAY = 86400;
export const JD_J2000 = 2451545.0;
