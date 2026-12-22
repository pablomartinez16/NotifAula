### 🔒 Novedades de NotifAula v1.2.0

- **Endurecimiento de seguridad en conexiones y enlaces**:
  - Validación estricta del dominio oficial `https://aulavirtual.ual.es` tanto en el almacenamiento de cookies como en las peticiones a la API y la pantalla de inicio de sesión.
  - Verificación de enlaces seguros (`HTTPS`) antes de abrir el navegador o descargar actualizaciones oficiales desde este repositorio de GitHub.
  - Refuerzo del visor de inicio de sesión (bloqueo de acceso a archivos locales y activación de Safe Browsing) y bloqueo explícito de tráfico sin cifrar (`usesCleartextTraffic="false"`).
- **Actualización de librerías clave**: `androidx.security:security-crypto` pasa a su versión estable (`1.1.0`), junto con actualizaciones de `WorkManager` y `Gson`.
- **Incluye todas las mejoras de v1.1.1**: re-sincronización automática al recuperar Wi-Fi/datos y registro de diagnóstico anónimo con botón de reporte rápido en `ⓘ`.

---

### 📲 Cómo instalar o actualizar en Android
1. Descarga el archivo **`NotifAula.apk`** que aparece abajo en **Assets**.
2. Ábrelo en tu móvil o tablet Android para actualizar **NotifAula** directamente encima de la versión anterior (conservarás tu sesión y tus avisos).
