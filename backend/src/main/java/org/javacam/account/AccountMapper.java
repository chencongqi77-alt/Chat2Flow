package org.javacam.account;

import org.apache.ibatis.annotations.*;

@Mapper
interface AccountMapper {
    @Select("SELECT password_hash FROM library_user WHERE username=#{username}")
    String passwordHash(String username);
    @Insert("INSERT INTO library_user(username,password_hash) VALUES(#{username},#{hash})")
    void register(String username, String hash);
}
