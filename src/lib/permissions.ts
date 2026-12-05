'use client';

import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/lib/supabaseClient';

export type ConfigurableRole = 'admin' | 'cajero' | 'toma_pedidos';

export type PermissionKey =
  | 'pos'
  | 'pedidos'
  | 'inventario'
  | 'mesas'
  | 'caja'
  | 'fiados'
  | 'reportes'
  | 'reportes_financieros'
  | 'anular_facturas'
  | 'eliminar_facturas'
  | 'usuarios'
  | 'ver_ventas_meseros'
  | 'imprimir_tickets'
  | 'configurar_impresora';

export interface PermissionMeta {
  key: PermissionKey;
  label: string;
  description: string;
  category: 'modulos' | 'acciones';
}

export const PERMISSION_DEFINITIONS: PermissionMeta[] = [
  {
    key: 'pos',
    label: 'Caja POS (Facturar)',
    description: 'Cobrar comandas, venta rápida e imprimir tirillas.',
    category: 'modulos',
  },
  {
    key: 'pedidos',
    label: 'Tomar Pedidos',
    description: 'Enviar comandas a mesas y ver mis ventas del turno.',
    category: 'modulos',
  },
  {
    key: 'inventario',
    label: 'Gestionar Inventario',
    description: 'Crear/editar productos, categorías, combos y ajustar stock.',
    category: 'modulos',
  },
  {
    key: 'mesas',
    label: 'Gestionar Mesas y Zonas',
    description: 'Crear, editar, activar o eliminar mesas del bar.',
    category: 'modulos',
  },
  {
    key: 'caja',
    label: 'Control de Caja',
    description: 'Abrir/cerrar turnos, registrar gastos y ver arqueos.',
    category: 'modulos',
  },
  {
    key: 'fiados',
    label: 'Gestionar Fiados',
    description: 'Crear cuentas corrientes, fiar ventas y registrar abonos.',
    category: 'modulos',
  },
  {
    key: 'reportes',
    label: 'Ver Reportes',
    description: 'Consultar ventas del período, gráficas y facturas.',
    category: 'modulos',
  },
  {
    key: 'usuarios',
    label: 'Gestionar Usuarios',
    description: 'Crear, editar o desactivar cuentas de empleados.',
    category: 'modulos',
  },
  {
    key: 'ver_ventas_meseros',
    label: 'Ver Ventas de Tomadores',
    description: 'Ver cuánto vendió cada mesero/tomador por mesa y turno.',
    category: 'acciones',
  },
  {
    key: 'anular_facturas',
    label: 'Anular Facturas Cobradas',
    description: 'Anular facturas con motivo y reintegrar inventario.',
    category: 'acciones',
  },
  {
    key: 'eliminar_facturas',
    label: 'Eliminar Facturas Definitivamente',
    description: 'Borrar facturas físicamente de la base de datos.',
    category: 'acciones',
  },
  {
    key: 'reportes_financieros',
    label: 'Ver Costos, Utilidad y Auditoría',
    description: 'Ver márgenes de ganancia, costos de compra y log de auditoría.',
    category: 'acciones',
  },
  {
    key: 'imprimir_tickets',
    label: 'Imprimir Recibos / Comandas / Turnos',
    description: 'Controla si este rol puede imprimir tirillas, cuentas o reportes térmicos.',
    category: 'acciones',
  },
  {
    key: 'configurar_impresora',
    label: 'Configurar Impresora Térmica',
    description: 'Permite cambiar ancho (58mm/80mm), USB/Bluetooth y ajustes de impresora.',
    category: 'acciones',
  },
];

export type RolePermissionsMap = Record<ConfigurableRole, Record<PermissionKey, boolean>>;

export const DEFAULT_ROLE_PERMISSIONS: RolePermissionsMap = {
  admin: {
    pos: true,
    pedidos: true,
    inventario: true,
    mesas: true,
    caja: true,
    fiados: true,
    reportes: true,
    reportes_financieros: true,
    anular_facturas: true,
    eliminar_facturas: true,
    usuarios: true,
    ver_ventas_meseros: true,
    imprimir_tickets: true,
    configurar_impresora: true,
  },
  cajero: {
    pos: true,
    pedidos: true,
    inventario: true,
    mesas: true,
    caja: true,
    fiados: true,
    reportes: true,
    reportes_financieros: false,
    anular_facturas: true,
    eliminar_facturas: false,
    usuarios: false,
    ver_ventas_meseros: true,
    imprimir_tickets: true,
    configurar_impresora: false,
  },
  toma_pedidos: {
    pos: false,
    pedidos: true,
    inventario: false,
    mesas: false,
    caja: false,
    fiados: false,
    reportes: false,
    reportes_financieros: false,
    anular_facturas: false,
    eliminar_facturas: false,
    usuarios: false,
    ver_ventas_meseros: false,
    imprimir_tickets: false,
    configurar_impresora: false,
  },
};

export function cloneDefaultPermissions(): RolePermissionsMap {
  return {
    admin: { ...DEFAULT_ROLE_PERMISSIONS.admin },
    cajero: { ...DEFAULT_ROLE_PERMISSIONS.cajero },
    toma_pedidos: { ...DEFAULT_ROLE_PERMISSIONS.toma_pedidos },
  };
}

export function hasPermission(
  permissions: RolePermissionsMap,
  role: string | null | undefined,
  key: PermissionKey
): boolean {
  if (!role) return false;
  if (role === 'super_admin') return true;
  if (role === 'admin' || role === 'cajero' || role === 'toma_pedidos') {
    return Boolean(permissions[role]?.[key]);
  }
  return false;
}

export async function loadRolePermissionsMap(): Promise<{
  map: RolePermissionsMap;
  tableExists: boolean;
}> {
  const map = cloneDefaultPermissions();
  try {
    const { data, error } = await supabase
      .from('role_permissions')
      .select('role, permission_key, enabled');

    if (error) {
      return { map, tableExists: false };
    }

    for (const row of data ?? []) {
      const r = row.role as ConfigurableRole;
      const k = row.permission_key as PermissionKey;
      if ((r === 'admin' || r === 'cajero' || r === 'toma_pedidos') && k in map[r]) {
        map[r][k] = Boolean(row.enabled);
      }
    }
    return { map, tableExists: true };
  } catch {
    return { map, tableExists: false };
  }
}

export function useRolePermissions(role?: string | null) {
  const [permissions, setPermissions] = useState<RolePermissionsMap>(cloneDefaultPermissions);
  const [loaded, setLoaded] = useState(false);

  const reload = useCallback(async () => {
    const { map } = await loadRolePermissionsMap();
    setPermissions(map);
    setLoaded(true);
  }, []);

  useEffect(() => {
    void reload();
  }, [role, reload]);

  const can = useCallback(
    (key: PermissionKey) => hasPermission(permissions, role, key),
    [permissions, role]
  );

  return { permissions, loaded, can, reload };
}
