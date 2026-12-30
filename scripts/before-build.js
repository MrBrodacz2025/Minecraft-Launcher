const fs = require('fs');
const path = require('path');

/**
 * Before build script
 * Verifies that every platform has the icon resources electron-builder expects.
 */

async function beforeBuild(context) {
  console.log('🔧 Running before-build script...');

  const projectRoot = context.appDir || process.cwd();
  const buildDir = path.join(projectRoot, 'build');
  const assetsDir = path.join(projectRoot, 'assets');

  if (!fs.existsSync(buildDir)) {
    fs.mkdirSync(buildDir, { recursive: true });
    console.log('📁 Created build directory');
  }

  if (!fs.existsSync(assetsDir)) {
    fs.mkdirSync(assetsDir, { recursive: true });
    console.log('📁 Created assets directory');
  }

  // Paths match electron-builder.json (buildResources = build)
  const requiredIcons = {
    win: ['icons/icon.ico'],
    mac: ['icons/icon.icns'],
    linux: ['icons'],
  };

  const platform = context.platform?.name || process.platform;
  const key = platform === 'win32' || platform === 'windows'
    ? 'win'
    : platform === 'darwin' || platform === 'mac'
      ? 'mac'
      : platform === 'linux'
        ? 'linux'
        : null;

  if (key) {
    for (const relativePath of requiredIcons[key]) {
      const iconPath = path.join(buildDir, relativePath);
      if (!fs.existsSync(iconPath)) {
        throw new Error(`Missing required icon resource: build/${relativePath}`);
      }
    }
  }

  console.log('✅ Before-build script completed');
  return true;
}

module.exports = beforeBuild;

// Run directly if called from command line
if (require.main === module) {
  beforeBuild({ appDir: process.cwd() })
    .then(() => process.exit(0))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
