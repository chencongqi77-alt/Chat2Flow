package org.javacam.account;

import java.nio.charset.StandardCharsets;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;

@Service
class AccountService {
    private final AccountMapper db;
    private final PasswordEncoder encoder;

    AccountService(AccountMapper db, PasswordEncoder encoder) {
        this.db = db; this.encoder = encoder;
    }

    void register(String username,String password) {
        if (username == null || !username.matches("[\\p{L}0-9._-]{2,48}") || password == null ||
                password.length() < 8 || password.getBytes(StandardCharsets.UTF_8).length > 72)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,"用户名需 2–48 个字符，密码至少 8 个字符且不超过 72 字节");
        try { db.register(username,encoder.encode(password)); }
        catch (DuplicateKeyException e) { throw new ResponseStatusException(HttpStatus.CONFLICT,"用户名已被使用"); }
    }
}
