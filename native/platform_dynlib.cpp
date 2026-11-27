#include "platform_dynlib.h"

#include <cstdio>

#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <dlfcn.h>
#endif

namespace aio {
namespace platform {
namespace {

#if defined(_WIN32)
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

} // namespace

const char *defaultEngineLibraryName()
{
#if defined(_WIN32)
    return "allinone.dll";
#elif defined(__APPLE__)
    return "liballinone.dylib";
#else
    return "liballinone.so";
#endif
}

DynLib loadLibrary(const std::string &pathUtf8)
{
#if defined(_WIN32)
    const std::wstring wide = pathUtf8.empty() ? utf8ToWide(defaultEngineLibraryName()) : utf8ToWide(pathUtf8);
    if (wide.empty()) return nullptr;
    return reinterpret_cast<DynLib>(LoadLibraryW(wide.c_str()));
#else
    const char *path = pathUtf8.empty() ? defaultEngineLibraryName() : pathUtf8.c_str();
    return dlopen(path, RTLD_NOW | RTLD_LOCAL);
#endif
}

void *getSymbol(DynLib lib, const char *name)
{
    if (!lib || !name) return nullptr;
#if defined(_WIN32)
    return reinterpret_cast<void *>(GetProcAddress(reinterpret_cast<HMODULE>(lib), name));
#else
    return dlsym(lib, name);
#endif
}

std::string lastErrorMessage()
{
#if defined(_WIN32)
    const DWORD err = GetLastError();
    char buf[64];
    std::snprintf(buf, sizeof(buf), "error %lu", static_cast<unsigned long>(err));
    return buf;
#else
    const char *msg = dlerror();
    return msg ? std::string(msg) : std::string("dlopen failed");
#endif
}

} // namespace platform
} // namespace aio
