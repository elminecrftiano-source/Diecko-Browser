# Diecko-Browser
# Diecko Browser

Diecko es un navegador rápido, seguro y ligero basado en Chromium. Está construido con Electron para ofrecer una experiencia fluida de escritorio sin añadir complejidad innecesaria.

## Por qué elegir Diecko

- **Ligero:** diseñado para ocupar poco espacio y utilizar recursos de forma eficiente.
- **Rápido:** navegación ágil con pestañas, carga web fluida y una interfaz optimizada.
- **Seguro:** ejecuta el contenido web aislado, mantiene Node.js fuera de las páginas y controla los enlaces y canales internos.
- **Compatible con extensiones de Chrome:** permite instalar y gestionar extensiones de Chrome desde el Chrome Web Store o cargar extensiones locales.
- **Más privacidad:** incluye un botón para borrar datos de navegación y limpiar mucha de la información de actividad que recopila Windows, como el historial reciente de Timeline y las listas de acceso rápido.

## Características

- Pestañas y navegación por pestañas.
- Gestor de extensiones de Chrome.
- Soporte para extensiones descargadas desde el Chrome Web Store.
- Carga de extensiones Chromium locales.
- Descargas integradas.
- Borrado rápido de rastros de navegación y actividad de Windows.
- Instalador sencillo para Windows.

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