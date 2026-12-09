package org.javacam.reading;

import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Select;

@Mapper
interface PageIndexMapper {
    @Select("SELECT page_data FROM page_index WHERE document_version=#{version} AND parser_version=#{parser}")
    String index(String version,String parser);

    @Insert("""
        INSERT INTO page_index(document_version,parser_version,page_data) VALUES(#{version},#{parser},#{payload})
        ON DUPLICATE KEY UPDATE parser_version=page_index.parser_version
        """)
    void store(String version,String parser,String payload);
}
