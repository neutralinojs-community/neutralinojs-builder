const fs = require("fs");
const path = require("path");
const {
    cliOptions,
    resolvedConfig: resolvedConfigTemplate
} = require("../constants/configschema");

function resolveConfig(
    args = process.argv.slice(2)
) {
    const cliConfig = {
        ...cliOptions
    };
    const finalConfig = {
        ...resolvedConfigTemplate
    };

    cliConfig.target = args[0] || null;

    cliConfig.arch = args[1]
        ? args[1].replace("--", "")
        : null;



    const configPath = path.join(process.cwd(), "neutralino.config.json");
    if (!fs.existsSync(configPath)) {
        throw new Error(
            `neutralino.config.json not found in ${process.cwd()}. Run neu builder from your project root.`
        );
    }

    const raw = fs.readFileSync(
        configPath,
        "utf-8"
    ).replace(/^\uFEFF/, "");
    const config = JSON.parse(raw);

    const hostPlatform =
        process.platform === "win32"
            ? "windows"
            : process.platform;

    const builderConfig =
        config.cli?.builder || {};

    let targetPlatform = null;

    let targetConfig = null;

    for (const platform in builderConfig) {

        const targets =
            builderConfig[platform].targets || [];
        const matchedTarget =
            targets.find(
                (target) =>
                    target.target === cliConfig.target
            );
        if (matchedTarget) {
            targetPlatform = platform;
            targetConfig = matchedTarget;
            break;
        }
    }

    if (!targetConfig) {
        const availableTargets = Object.values(builderConfig)
            .flatMap(platform => platform.targets || [])
            .map(target => target.target);

        throw new Error(`Unknown target '${cliConfig.target}'. Available targets: ${availableTargets.join(", ")}`);
    }
    finalConfig.hostPlatform =
        hostPlatform;
    finalConfig.targetPlatform =
        targetPlatform;
    finalConfig.target =
        targetConfig.target || null;

    finalConfig.arch =
        cliConfig.arch
        || targetConfig.arch?.[0];



    const binaryName = config.cli?.binaryName || null;
    const appName = config.cli?.appName || config.applicationName || "Neutralino Application";


    finalConfig.metadata = {
        applicationId: config.applicationId || null,
        applicationName: appName,
        binaryName: binaryName,
        version: config.version || "1.0.0",
        maintainer: targetConfig.maintainer || "Unknown",
        category: targetConfig.category || "Utility",
        description: targetConfig.description || "Neutralino Application",
        resolvedBinaryName: null
    }; 
    finalConfig.assets = {

        icon:
            targetConfig.icon || null,

        license:
            targetConfig.license || null,

        sidebarImage:
            targetConfig.sidebarImage || null,

        headerImage:
            targetConfig.headerImage || null,

        background:
            targetConfig.background || null,

    };
    finalConfig.metadata = {

        applicationId:
            config.applicationId || null,

        applicationName:
            config.applicationName || "Neutralino Application",
        version:
            config.version || "1.0.0",

        maintainer:
            targetConfig.maintainer || "Unknown",

        category:
            targetConfig.category || "Utility",

        description:
            targetConfig.description || "Neutralino Application",

        resolvedBinaryName: null
    };
    finalConfig.maintainerScripts = {
        preinst: targetConfig.preinst || null,
        postinst: targetConfig.postinst || null,
        prerm: targetConfig.prerm || null,
        postrm: targetConfig.postrm || null
    }
    finalConfig.paths = {
        output:
            targetConfig.output
            || "/dist"

    };

    return finalConfig;

}

module.exports = resolveConfig;