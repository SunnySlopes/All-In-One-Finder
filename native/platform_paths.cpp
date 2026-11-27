#include "platform_paths.h"

#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <string>

#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <limits.h>
#include <unistd.h>
#if defined(__APPLE__)
#include <mach-o/dyld.h>
#endif
#endif

namespace aio {
namespace platform {
namespace {

#if defined(_WIN32)
std::string wideToUtf8(const std::wstring &text)
{
    if (text.empty()) return {};
    const int needed = WideCharToMultiByte(CP_UTF8, 0, text.data(), static_cast<int>(text.size()),
                                           nullptr, 0, nullptr, nullptr);
    if (needed <= 0) return {};
    std::string out(static_cast<size_t>(needed), '\0');
    WideCharToMultiByte(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), out.data(), needed,
                        nullptr, nullptr);
    return out;
}

std::wstring utf8ToWide(const std::string &text)
{
    if (text.empty()) return {};
    const int needed = MultiByteToWideChar(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), nullptr, 0);
    if (needed <= 0) return {};
    std::wstring out(static_cast<size_t>(needed), L'\0');
    MultiByteToWideChar(CP_UTF8, 0, text.data(), static_cast<int>(text.size()), out.data(), needed);
    return out;
}
#endif

std::string homeDirUtf8()
{
#if defined(_WIN32)
    return getEnvUtf8("USERPROFILE");
#else
    const char *home = std::getenv("HOME");
    return home ? std::string(home) : std::string();
#endif
}

} // namespace

std::string joinPathUtf8(const std::string &a, const std::string &b)
{
    if (a.empty()) return b;
    if (b.empty()) return a;
    const char sep =
#if defined(_WIN32)
        '\\';
#else
        '/';
#endif
    if (a.back() == '/' || a.back() == '\\') return a + b;
    return a + sep + b;
}

bool createDirectoriesUtf8(const std::string &pathUtf8)
{
    if (pathUtf8.empty()) return false;
    std::error_code ec;
    std::filesystem::create_directories(std::filesystem::u8path(pathUtf8), ec);
    return !ec;
}

std::string getEnvUtf8(const char *name)
{
    if (!name || !*name) return {};
#if defined(_WIN32)
    const std::wstring wideName = utf8ToWide(name);
    const DWORD length = GetEnvironmentVariableW(wideName.c_str(), nullptr, 0);
    if (length == 0) return {};
    std::wstring value(length, L'\0');
    const DWORD written = GetEnvironmentVariableW(wideName.c_str(), value.data(), length);
    if (written == 0) return {};
    value.resize(written);
    return wideToUtf8(value);
#else
    const char *value = std::getenv(name);
    return value ? std::string(value) : std::string();
#endif
}

bool setEnvUtf8(const char *name, const std::string &valueUtf8)
{
    if (!name || !*name) return false;
#if defined(_WIN32)
    return SetEnvironmentVariableW(utf8ToWide(name).c_str(), utf8ToWide(valueUtf8).c_str()) != 0;
#else
    return setenv(name, valueUtf8.c_str(), 1) == 0;
#endif
}

std::string exeDirUtf8()
{
#if defined(_WIN32)
    wchar_t path[MAX_PATH * 2] = {};
    const DWORD n = GetModuleFileNameW(nullptr, path, static_cast<DWORD>(sizeof(path) / sizeof(path[0])));
    std::wstring full(path, n);
    const size_t slash = full.find_last_of(L"\\/");
    return wideToUtf8(slash == std::wstring::npos ? std::wstring(L".") : full.substr(0, slash));
#elif defined(__APPLE__)
    uint32_t size = 0;
    _NSGetExecutablePath(nullptr, &size);
    std::string buf(size > 0 ? size : 1, '\0');
    if (_NSGetExecutablePath(buf.data(), &size) != 0) return ".";
    buf.resize(strlen(buf.c_str()));
    const size_t slash = buf.find_last_of('/');
    return slash == std::string::npos ? std::string(".") : buf.substr(0, slash);
#else
    char path[PATH_MAX] = {};
    const ssize_t n = readlink("/proc/self/exe", path, sizeof(path) - 1);
    if (n <= 0) return ".";
    path[n] = '\0';
    std::string full(path);
    const size_t slash = full.find_last_of('/');
    return slash == std::string::npos ? std::string(".") : full.substr(0, slash);
#endif
}

std::string defaultDataDirUtf8()
{
#if defined(_WIN32)
    const std::string local = getEnvUtf8("LOCALAPPDATA");
    if (!local.empty()) return joinPathUtf8(joinPathUtf8(local, "All-In-One Finder"), "userdata");
    return joinPathUtf8(exeDirUtf8(), "userdata");
#elif defined(__APPLE__)
    const std::string home = homeDirUtf8();
    if (!home.empty())
        return joinPathUtf8(joinPathUtf8(joinPathUtf8(home, "Library/Application Support"), "All-In-One Finder"),
                            "userdata");
    return joinPathUtf8(exeDirUtf8(), "userdata");
#else
    std::string base = getEnvUtf8("XDG_DATA_HOME");
    if (base.empty())
    {
        const std::string home = homeDirUtf8();
        base = home.empty() ? std::string() : joinPathUtf8(home, ".local/share");
    }
    if (!base.empty()) return joinPathUtf8(joinPathUtf8(base, "all-in-one-finder"), "userdata");
    return joinPathUtf8(exeDirUtf8(), "userdata");
#endif
}

void ensureDataDirEnv()
{
    if (!getEnvUtf8("AIO_DATA_DIR").empty()) return;
    const std::string dir = defaultDataDirUtf8();
    createDirectoriesUtf8(dir);
    setEnvUtf8("AIO_DATA_DIR", dir);
}

} // namespace platform
} // namespace aio
