// aio-engine — product sidecar + regression/CLI driver around the allinone
// shared library.
//
// The legacy Win32 host still self-spawns `aio-host.exe --engine` with the same
// stdio protocol. Tauri (and packaging scripts) ship this binary as the sidecar.
//
//   aio-engine --abi
//   aio-engine --call <op> [json]
//   aio-engine --batch <file>      one {"id":N,"op":...,"args":...} per line
//   aio-engine --serve             length-prefixed frames on stdin/stdout
#include <cstdio>
#include <fstream>
#include <string>

#include "aio_capi.h"
#include "engine_server.h"
#include "platform_dynlib.h"
#include "platform_paths.h"

int main(int argc, char **argv)
{
    std::string dll;
    std::string op;
    std::string args;
    std::string batchPath;
    bool serve = false;
    bool abiOnly = false;

    for (int i = 1; i < argc; ++i)
    {
        const std::string arg = argv[i];
        if (arg == "--serve") serve = true;
        else if (arg == "--abi") abiOnly = true;
        else if (arg == "--batch" && i + 1 < argc) batchPath = argv[++i];
        else if (arg == "--dll" && i + 1 < argc) dll = argv[++i];
        else if (arg == "--call" && i + 1 < argc) op = argv[++i];
        else if (!arg.empty() && arg[0] != '-') args = arg;
    }

    if (abiOnly)
    {
        std::printf("%d\n", AIO_ABI_VERSION);
        return 0;
    }

    // Trial/geode checkpoints land under AIO_DATA_DIR. Prefer an explicit env,
    // otherwise use the platform default app-data userdata directory.
    aio::platform::ensureDataDirEnv();

    const std::string library =
        dll.empty() ? aio::platform::joinPathUtf8(aio::platform::exeDirUtf8(),
                                                  aio::platform::defaultEngineLibraryName())
                    : dll;
    if (!aio::loadEngine(library)) return 3;

    if (serve) return aio::runServer();

    if (!batchPath.empty())
    {
        std::ifstream input(batchPath, std::ios::binary);
        if (!input)
        {
            std::fprintf(stderr, "cannot open %s\n", batchPath.c_str());
            return 2;
        }
        std::string line;
        while (std::getline(input, line))
        {
            if (!line.empty() && line.back() == '\r') line.pop_back();
            if (line.empty()) continue;
            std::printf("%s\n", aio::handleRequest(line).c_str());
        }
        return 0;
    }

    if (op.empty())
    {
        std::printf("usage: aio-engine --call <op> [json] | --batch <file> | --serve | --abi\n");
        return 2;
    }
    std::printf("%s\n", aio::callOp(op, args).c_str());
    return 0;
}
