cmake_minimum_required(VERSION 3.24)
project(sotavento_native LANGUAGES CXX CUDA)

set(CMAKE_CUDA_ARCHITECTURES native)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CUDA_STANDARD 17)
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

add_executable(lbm_cuda
  src/main.cpp
  src/case_io.cpp
  src/force.cpp
  src/solver.cu
)
