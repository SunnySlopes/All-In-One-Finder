// Cross-platform dynamic library loading for the engine sidecar.
#pragma once

#include <string>

namespace aio {
namespace platform {

#if defined(_WIN32)
using DynLib = void *; // HMODULE
#else
using DynLib = void *; // dlopen handle
#endif

/** Default shared-library file name for the allinone engine on this platform. */
const char *defaultEngineLibraryName();

/** Load a shared library. Empty path uses defaultEngineLibraryName() via normal search. */
DynLib loadLibrary(const std::string &pathUtf8);

/** Resolve an exported symbol; returns nullptr on failure. */
void *getSymbol(DynLib lib, const char *name);

/** Last OS error as a short UTF-8 message (best-effort). */
std::string lastErrorMessage();

} // namespace platform
} // namespace aio
