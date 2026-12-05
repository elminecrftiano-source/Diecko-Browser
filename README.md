# Diecko Browser
<img width="1306" height="834" alt="imagen" src="https://github.com/user-attachments/assets/db1a62b0-6c72-48c5-b709-2b3aa657504e" />

Diecko es un navegador moderno, rápido, seguro y ligero basado en **Chromium**. Está construido con **Electron** para ofrecer una experiencia de navegación cómoda, ágil y eficiente directamente desde Windows.

Su objetivo es combinar la potencia de un navegador basado en tecnologías web con una interfaz limpia y herramientas pensadas para proteger tu privacidad. Diecko ofrece una experiencia sencilla desde el primer momento: abre pestañas, navega por Internet, instala tus extensiones favoritas y limpia tu actividad con un solo clic.

---

## ⚡ Rápido

Diecko está diseñado para responder con rapidez y mantener una navegación fluida.

- Apertura y cambio ágil entre pestañas.
- Interfaz moderna y optimizada.
- Acceso directo a motores de búsqueda.
- Administración sencilla de la página de inicio.
- Navegación web basada en el motor Chromium.
- Descargas integradas dentro del navegador.

Puedes realizar búsquedas, abrir enlaces y organizar varias páginas a la vez sin perder velocidad ni claridad.

---

## 🪶 Ligero

Diecko busca ser una opción práctica y poco pesada para el equipo.

- Aplicación de escritorio sencilla de instalar.
- Interfaz minimalista sin elementos innecesarios.
- Instalador NSIS independiente para Windows.
- Recursos optimizados para mantener el navegador fácil de usar.
- Preparado para instalarse en el equipo desde un paquete Windows.

Diecko ofrece las funciones esenciales de navegación sin convertir la experiencia en algo complicado o recargado.

---

## 🔒 Seguro y privado

La seguridad y la privacidad son una parte importante de Diecko.

- Contenido web ejecutado en vistas aisladas y con sandbox.
- Node.js deshabilitado dentro de las páginas web.
- Los canales internos están limitados por una lista de permisos.
- Los enlaces externos pasan por controles antes de abrirse.
- Las funciones sensibles solo están disponibles desde el interfaz autorizado del navegador.
- Incluye herramientas para borrar datos almacenados durante la navegación.

Este enfoque ayuda a reducir la exposición del navegador y mantener separada la interfaz principal del contenido web cargado.

---

## 🧩 Extensiones de Chrome

Diecko permite usar extensiones compatibles con Chromium y Chrome.

- Gestiona extensiones desde el administrador integrado.
- Instala extensiones desde el **Chrome Web Store**.
- Carga extensiones Chromium locales sin necesidad de publicar una versión nueva.
- Activa o desactiva extensiones desde el gestor.
- Elimina extensiones que ya no quieras usar.
- Abre las páginas de opciones disponibles para cada extensión.

Gracias a esta compatibilidad, puedes personalizar Diecko con bloqueadores de anuncios, herramientas de productividad, gestores de contraseñas y muchas otras extensiones compatibles.

---

## 🧹 Botón para borrar rastros y actividad

Diecko incluye una función especial para limpiar información almacenada durante el uso del navegador y parte de la actividad que recopila Windows.

Con un botón puedes eliminar:

- Datos de navegación y almacenamiento de las sesiones web.
- Cookies y datos temporales del navegador.
- Caché, almacenamiento local y información relacionada con la navegación.
- Archivos de la caché de actividades de Windows.
- Archivos de destinos automáticos y destinos personalizados usados por Windows.
- Historial reciente y listas de acceso rápido utilizadas por el sistema.

Esta herramienta es especialmente útil si compartes el ordenador, necesitas borrar rápidamente rastros de tu actividad o quieres recuperar una experiencia más limpia y privada.

> ⚠️ La limpieza elimina datos locales. Comprueba qué información quieres conservar antes de utilizarla.

---

## 🌐 Funciones principales

- Navegador basado en Chromium.
- Compatibilidad con extensiones de Chrome y Chromium.
- Sistema de pestañas.
- Barra de navegación con botones de atrás y adelante.
- Recarga y detención de carga.
- Cambio de motor de búsqueda.
- Configuración de página de inicio.
- Panel para administrar extensiones.
- Instalación de extensiones locales.
- Descargas desde páginas web.
- Apertura segura de enlaces.
- Limpieza de rastros de navegación y actividad de Windows.
- Instalador sencillo para Windows.
- Interfaz oscura moderna.

---

## Desarrollo

Requisitos: Windows 10/11 y Node.js 20 o posterior.

```powershell
npm ci
npm start

Compilar el instalador
PowerShell

npm run dist

El instalador NSIS se genera en dist/.
Seguridad

    El contenido web se ejecuta en vistas de invitado con sandbox.

    Node.js permanece deshabilitado en los renderizadores web.

    Los canales IPC principales validan el remitente.

    Las descargas y enlaces externos usan protocolos permitidos.

    Las extensiones se cargan desde carpetas locales o el Chrome Web Store.


---

> **⚠️ Aviso importante:** Recuerda quitarle la extensión `.txt` al index.html.txt para dejarlo como index.html
