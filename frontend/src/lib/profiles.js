/** Mensaje de error de una respuesta JSON de perfil, o null si todo salio bien. */
export function profileFailure(json) {
  if (json?.ok === true) return null;
  const failed = (json?.results || []).filter((r) => !r.ok).map((r) => r.module);
  return `El perfil terminó con errores${failed.length ? `: ${failed.join(', ')}` : ''}.`;
}
