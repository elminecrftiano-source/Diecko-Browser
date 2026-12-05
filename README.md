# Diecko-Browser
# Diecko Browser

Diecko es un navegador privado de escritorio construido con Electron. Incluye pestañas, navegación rápida, gestión de extensiones Chromium, descargas y limpieza de datos de navegación.

## Desarrollo

Requisitos: Windows 10/11 y Node.js 20 o posterior.

```powershell
npm ci
npm start
```

## Compilar el instalador

```powershell
npm run dist
```

El instalador NSIS se genera en `dist/`.

## Seguridad

- El contenido web se ejecuta en vistas de invitado con sandbox.
- Node.js permanece deshabilitado en los renderizadores web.
- Los canales IPC principales validan el remitente.
- Las descargas y enlaces externos usan protocolos permitidos.
- Las extensiones se cargan desde carpetas locales o el Chrome Web Store.