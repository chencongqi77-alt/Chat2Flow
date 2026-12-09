package org.javacam.config;

import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Select;

@Mapper
interface DatabaseMapper {
    record DatabaseStatus(String status, String database, String version) {}

    @Select("SELECT 'up' AS status, DATABASE() AS db_name, VERSION() AS db_version")
    DatabaseStatus probe();
}
