// Shared engine server used by the host (--engine child) and by aio-engine.
//
// Loads the allinone shared library, exposes a JSON op call, and can serve
// length-prefixed request frames on stdio:
//   request : u32 LE length | {"id":N,"op":"...","args":...}
//   response: u32 LE length | {"id":N,"ok":true,...}
#pragma once

#include <string>

namespace aio {

// Loads the engine shared library from dllPathUtf8 (or the platform default
// name when empty) and checks the ABI. Path is UTF-8.
bool loadEngine(const std::string &dllPathUtf8);

#if defined(_WIN32)
// Wide-path overload for the existing Win32 host.
bool loadEngine(const std::wstring &dllPath);
#endif

// Calls one op. `args` is the JSON text of the single argument ("" for none).
// Returns the DLL envelope ({"ok":...}); never returns nullptr.
std::string callOp(const std::string &op, const std::string &args);

// Handles one request line/object ({"id":N,"op":...,"args":...}) and returns the
// response envelope with the id echoed back. Shared by the frame server and by
// the CLI batch driver so both parse JSON identically.
std::string handleRequest(const std::string &request);

// Serves frames on stdin/stdout until EOF. Returns a process exit code.
int runServer();

} // namespace aio
