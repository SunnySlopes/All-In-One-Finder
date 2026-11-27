// App data / session path helpers for the engine sidecar (and future shells).
#pragma once

#include <string>

namespace aio {
namespace platform {

/** Directory containing the current executable (UTF-8). */
std::string exeDirUtf8();

/**
 * Default AIO_DATA_DIR when the environment variable is unset:
 *   Windows: %LOCALAPPDATA%/All-In-One Finder/userdata (fallback: <exe>/userdata)
 *   macOS:   ~/Library/Application Support/All-In-One Finder/userdata
 *   Linux:   $XDG_DATA_HOME/all-in-one-finder/userdata or ~/.local/share/...
 */
std::string defaultDataDirUtf8();

/** Ensure AIO_DATA_DIR is set (creates the directory when possible). */
void ensureDataDirEnv();

/** Join two path segments with the platform separator (UTF-8). */
std::string joinPathUtf8(const std::string &a, const std::string &b);

/** Create a directory (and parents when possible). Returns false on failure. */
bool createDirectoriesUtf8(const std::string &pathUtf8);

/** Read an environment variable as UTF-8 (empty if unset). */
std::string getEnvUtf8(const char *name);

/** Set an environment variable from UTF-8. */
bool setEnvUtf8(const char *name, const std::string &valueUtf8);

} // namespace platform
} // namespace aio
