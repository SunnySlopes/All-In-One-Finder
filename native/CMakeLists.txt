cmake_minimum_required(VERSION 3.20)
project(allinone C CXX)

if (MSVC)
  message(FATAL_ERROR "MSVC is not supported. Use the MSYS2 UCRT64 gcc toolchain.")
endif()

set(CMAKE_C_STANDARD 11)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(CUBI "${CMAKE_SOURCE_DIR}/../tools/cubiomes")
# 结构内容求值（古城箱子 / 海绵房 / 战利品 / 试炼布局 / 末地门）：独立子模块。
# 作为子项目时复用本仓的公共 cubiomes，不读取 tools/loots/cubiomes。
set(LOOTS "${CMAKE_SOURCE_DIR}/../tools/loots")
if (NOT EXISTS "${CUBI}/finders.h")
  message(FATAL_ERROR "tools/cubiomes is empty; run: git submodule update --init tools/cubiomes")
endif()
if (NOT EXISTS "${LOOTS}/include/loots/loots.h")
  message(FATAL_ERROR "tools/loots is empty; run: git submodule update --init tools/loots")
endif()
set(LOOTS_BUILD_CLI OFF CACHE BOOL "" FORCE)
set(LOOTS_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(LOOTS_WITH_INTERNAL_CUBIOMES OFF CACHE BOOL "" FORCE)
add_subdirectory("${LOOTS}" "${CMAKE_BINARY_DIR}/loots")

# quadbase.c and xradv.c are intentionally absent:
#   - quadbase.c: witch-hut quad search (getQuadHutCst/searchAll48/scanForQuads).
#     Nothing in AIO or in cubiomes' own finders.c calls it.
#   - xradv.c: a developer-only generator that emits xrms.c (already committed);
#     every function in it is static and nothing includes or calls the file.
# xrms.c / sin.c hold the large lookup tables previously inlined via headers.
set(CUBI_ROOT_SOURCES
  finders.c carver.c generator.c layers.c biomenoise.c biomes.c noise.c
  terrainnoise.c util.c xrms.c sin.c
)
set(CUBI_SOURCES "")
foreach(src ${CUBI_ROOT_SOURCES})
  list(APPEND CUBI_SOURCES "${CUBI}/${src}")
endforeach()
# 26.3 需要的 float Perlin / climate 接口单独放进 cubiomes263_compat.c，
# 样条表使用 native/tables/spline263.h。loots 的 26.3+ 试炼密室深暗之域门控
# 通过 sampleBiomeClimate 调用这里的符号。地图群系生成继续走共享子模块的
# biomenoise.c；1.18–26.2 的结果保持不变。
list(APPEND CUBI_SOURCES "${CMAKE_CURRENT_SOURCE_DIR}/cubiomes263_compat.c")
# Explicit feature TUs only (no GLOB): AIO never compiles loot/** (~1.5 MB, no
# callers) and never compiles ore.c (no ore overlay; ore.h stays as a header-only
# RNG helper for util.c / mineshaft.c).
set(CUBI_FEATURES
  "${CUBI}/features/abandoned_camp.c"
  "${CUBI}/features/end_city.c"
  "${CUBI}/features/fortress.c"
  "${CUBI}/features/mineshaft.c"
  "${CUBI}/features/ocean_ruin.c"
  "${CUBI}/features/overworld_fossil.c"
  "${CUBI}/features/stronghold.c"
)
list(APPEND CUBI_SOURCES ${CUBI_FEATURES})

add_library(cubiomes_objs OBJECT ${CUBI_SOURCES})
set_target_properties(cubiomes_objs PROPERTIES POSITION_INDEPENDENT_CODE ON)
target_include_directories(cubiomes_objs PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}")
target_include_directories(cubiomes_objs PUBLIC "${CUBI}")
target_compile_options(cubiomes_objs PRIVATE
  -O3 -DNDEBUG -fwrapv -fno-semantic-interposition -mpopcnt
  -ffp-contract=off -fno-lto
  -ffunction-sections -fdata-sections
)

# WebView2 host engine: stable C ABI (aio_call/aio_free/aio_abi_version) on top of
# the Napi:: compatibility shim, so addon.cpp stays byte-for-byte unchanged.
set(ALLINONE_BINDING_SOURCES aio_capi.cpp napi_shim/napi_impl.cpp)
set(ALLINONE_BINDING_INCLUDES "${CMAKE_SOURCE_DIR}/napi_shim")

add_library(allinone SHARED
  addon.cpp
  map_service.cpp
  terrain_map.cpp
  trial_detail.cpp
  stronghold_detail.cpp
  ${ALLINONE_BINDING_SOURCES}
)
set_target_properties(allinone PROPERTIES
  PREFIX ""
  SUFFIX ".dll"
  OUTPUT_NAME "allinone"
)
target_include_directories(allinone PRIVATE
  ${ALLINONE_BINDING_INCLUDES}
  "${CMAKE_SOURCE_DIR}/../tools"
  "${CUBI}"
)
target_compile_definitions(allinone PRIVATE
  _WIN32
)
target_compile_options(allinone PRIVATE
  -O3 -DNDEBUG -fwrapv -fexceptions -flto -mpopcnt
  -ffunction-sections -fdata-sections
  -include "${CMAKE_CURRENT_SOURCE_DIR}/pre_cubiomes.h"
)
target_link_libraries(allinone PRIVATE
  cubiomes_objs loots
  -lwinpthread
)
target_link_options(allinone PRIVATE
  -flto
  -Wl,--gc-sections
  -s
  -static
  -static-libgcc
  -static-libstdc++
)
